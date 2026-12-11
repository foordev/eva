/**
 * The agent: one prompt in, a streamed answer out, with the tool loop, the
 * policy engine and the audit trail in between. Provider fallback is here too,
 * in our code rather than in the SDK's error path, because the SDK's retry
 * classification is not the same on every runtime.
 *
 * A sub-agent is this same function with a different role, a narrowed tool set
 * and a budget. There is no second loop: fallback, approvals, the redactor and
 * the audit trail cannot drift apart because there is only one of each.
 */
import { isStepCount, streamText } from "ai";
import { createRedactor, roleChain, runtimeConfig, type EvaConfig } from "@eva/config";
import {
  createConversation,
  finishRun,
  newRunId,
  recordMessage,
  recordToolCall,
  startRun,
  type EvaDatabase,
} from "@eva/memory";
import type { SecretStore } from "@eva/secrets";
import type { PolicyContext } from "@eva/tools";
import { assembleContext } from "./context";
import { memoryHandlers } from "./handlers";
import { resolveModel, type ModelOptions } from "./models";
import { plannedWaitMs, retryWaitMs } from "./retry";
import { SYSTEM_PROMPT } from "./prompt";
import { maybeSummarise } from "./summarise";
import {
  createHostTools,
  type Approver,
  type AuditEntry,
  type SpawnHandler,
  type ToolHandler,
} from "./tools-bridge";

/** Where a run sits in the tree. A top-level run has no parent and depth 0. */
export type RunJob = {
  /** The top-level run id this job belongs to, so a job's spend is one query. */
  id: string;
  /** 0 for the top-level run, 1 for its children. */
  depth: number;
  /** Job hashes already used in this lineage. */
  lineage: string[];
};

/** Why the loop ended. `model` means the model said it was done. */
export type StopReason = "model" | "steps" | "budget";

export type AskOptions = {
  config: EvaConfig;
  db: EvaDatabase;
  approve: Approver;
  policy: PolicyContext;
  /** Streaming callback, one text delta at a time. */
  onText?: (delta: string) => void;
  /** Structured progress: tool verdicts, fallbacks. */
  onEvent?: (event: AgentEvent) => void;
  conversationId?: string;
  modelOptions?: ModelOptions;
  /**
   * Which role answers. Config owns the role to model mapping, so a child run
   * asks for "worker" and never for a model.
   */
  role?: string;
  /** Set on a child run, so the audit trail keeps the parent link. */
  parentRunId?: string;
  /** The secret store, so a key pasted into the dashboard is the key used. */
  secrets?: SecretStore;
  /** Narrow the tool set. Absent means every registered tool. */
  tools?: string[];
  /** Executes `agent.spawn`. A child at the last depth gets none. */
  spawn?: SpawnHandler;
  /** Where this run sits. Absent means it is the top of its own tree. */
  job?: RunJob;
  /** A ceiling in dollars for this run, checked at every step boundary. */
  budget?: { ceilingUsd: number };
  /** The conversation channel: `cli`, `remote`, or `subagent`. */
  channel?: string;
  /** Override the system prompt. A child gets CHILD_PROMPT. */
  system?: string;
  /** Mint the run id in advance, so a card can name the run before it starts. */
  runId?: string;
  /** Step ceiling for this run, instead of `loop.maxSteps`. */
  maxSteps?: number;
  /** The lineage hash of this run's job, so a repeat inside a job is a cycle. */
  jobHash?: string;
  /**
   * Off for a run that must not carry the conversation: a child gets its job and
   * nothing else, and a wake carries its own prompt. Default on.
   */
  memory?: boolean;
  /** Executors for runner-side tools, when the caller has its own. */
  handlers?: Record<string, ToolHandler>;
  /**
   * An outside stop. The local page's stop button aborts this, and the run is
   * recorded as stopped rather than as a model failure, because a person
   * stopping something is not the same event as a provider breaking.
   */
  signal?: AbortSignal;
};

export type AgentEvent =
  | { type: "fallback"; from: string; to: string; error: string }
  | {
      /** A provider asked for time. The page shows the wait rather than a stall. */
      type: "waiting";
      provider: string;
      askedMs: number;
      waitMs: number;
      attempt: number;
      attempts: number;
    }
  | { type: "tool"; tool: string; decision: string; status: string; rule: string }
  | { type: "run"; runId: string }
  | { type: "spawn"; runId: string; job: string; depth: number }
  | { type: "stopped"; runId: string }
  | { type: "tool-phase"; tool: string; phase: "start" | "end"; status?: string };

export type AskResult = {
  text: string;
  model: string;
  runId: string;
  conversationId: string;
  steps: number;
  toolCalls: Array<{ tool: string; status: string; rule: string; approvedBy: string | null }>;
  /** Why the loop ended, so a parent can tell a finished job from a stopped one. */
  stoppedBy: StopReason;
  tokens: { in: number; out: number };
  costUsd: number;
};

/**
 * What a run cost, from the prices in config. A model with no price line costs
 * zero and says so by being absent from `subagents.prices`: the token counts are
 * still recorded, so the price can be filled in later without losing the history.
 */
export function costOf(
  price: { in: number; out: number } | undefined,
  tokens: { in: number; out: number },
): number {
  if (!price) return 0;
  return (tokens.in / 1_000_000) * price.in + (tokens.out / 1_000_000) * price.out;
}

const usageCount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

export async function ask(options: AskOptions, prompt: string): Promise<AskResult> {
  const { db } = options;
  // The config file is the default; a role chosen in the dashboard is read here,
  // per run, so a switch takes effect on the next message rather than on restart.
  const { config } = runtimeConfig(options.config, options.secrets);
  const conversationId =
    options.conversationId ??
    createConversation(db, options.channel ?? options.policy.channel, prompt.slice(0, 60));
  recordMessage(db, { conversationId, role: "user", content: prompt });

  const role = options.role ?? "chat";
  // The run id is minted here rather than inside startRun, because a top-level
  // run is its own job and the job id has to be the run id in the same row.
  const runId = options.runId ?? newRunId();
  const job: RunJob = options.job ?? { id: runId, depth: 0, lineage: [] };
  startRun(db, conversationId, {
    runId,
    role,
    parentRunId: options.parentRunId,
    jobId: job.id,
    ...(options.jobHash ? { jobHash: options.jobHash } : {}),
  });
  options.onEvent?.({ type: "run", runId });

  // A provider error can echo the request back, headers included. Nothing that
  // reaches the log, the run row or the fallback event passes through unscrubbed.
  const redact = createRedactor(config, options.secrets);

  const chain = roleChain(config, role);
  const maxSteps = options.maxSteps ?? config.loop.maxSteps;
  let lastError: Error | undefined;
  // One controller for the whole run: the budget can abort it, and so can the
  // stop button. A stop during a fallback must not let the next provider start.
  const controller = new AbortController();
  let stopped = false;
  const stop = () => {
    stopped = true;
    controller.abort();
  };
  if (options.signal?.aborted) stop();
  options.signal?.addEventListener("abort", stop, { once: true });

  // What this turn sees. Assembled once, before the provider loop, so a fallback
  // provider gets exactly the same prompt as the one that failed.
  const context =
    options.memory === false
      ? undefined
      : assembleContext(db, config, { conversationId, prompt });
  const systemPrompt = [
    options.system ?? SYSTEM_PROMPT,
    ...(context?.memoryBlock ? [context.memoryBlock] : []),
  ].join("\n\n");
  const handlers: Record<string, ToolHandler> = {
    ...memoryHandlers({ db, config, conversationId }),
    ...options.handlers,
  };

  // One queue, walked once. A provider that answers with a rate limit gets one
  // more attempt after the wait it asked for, and only the last provider in the
  // chain gets it: when another provider is left, its quota is untouched and
  // falling through beats sleeping. Before this, every provider was tried in the
  // same second, which cannot clear a limit that asks for sixty.
  const queue = [...chain];
  let waitedForLast = false;
  let attempts = 0;
  for (let index = 0; index < queue.length; index += 1) {
    const ref = queue[index] as string;
    if (stopped) break;
    attempts += 1;
    const next = queue[index + 1];
    const hostTools = createHostTools({
      policy: options.policy,
      approve: options.approve,
      timeoutMs: config.shell.timeoutMs,
      ...(options.tools ? { enabledTools: options.tools } : {}),
      ...(options.spawn ? { spawn: options.spawn } : {}),
      handlers,
      ...(options.onEvent
        ? {
            notify: (event: { phase: "start" | "end"; tool: string; status?: string }) =>
              options.onEvent?.({
                type: "tool-phase",
                tool: event.tool,
                phase: event.phase,
                ...(event.status ? { status: event.status } : {}),
              }),
          }
        : {}),
      origin: { runId, jobId: job.id, depth: job.depth, lineage: job.lineage },
      audit: (entry: AuditEntry) =>
        recordToolCall(db, {
          runId,
          tool: entry.tool,
          input: entry.input,
          output: entry.output,
          status: entry.status,
          durationMs: entry.durationMs,
          approvedBy: entry.approvedBy,
          tier: entry.tier,
          reason: entry.reason,
        }),
    });

    let emitted = false;
    // Per attempt, so a fallback provider is not charged for the failed one.
    let steps = 0;
    let tokensIn = 0;
    let tokensOut = 0;
    let lastFinish: string | undefined;
    let budgetAborted = false;
    const price = config.subagents.prices[ref];

    try {
      const { model } = resolveModel(ref, config, { ...options.modelOptions, secrets: options.secrets });
      // The SDK reports a provider failure through onError and ends the text
      // stream quietly, so without this a dead provider would look like an empty
      // answer recorded as a success.
      let streamError: Error | undefined;
      const result = streamText({
        model,
        system: systemPrompt,
        // Retries belong to the loop below, not to the SDK. The SDK's default is
        // two silent retries with its own backoff, which is how a 60 second
        // retry-after became three attempts inside two seconds and a run that
        // could never clear. One place owns the wait, and it can report it.
        maxRetries: 0,
        ...(context ? { messages: context.messages } : { prompt }),
        tools: hostTools.tools,
        stopWhen: isStepCount(maxSteps),
        abortSignal: controller.signal,
        onError: ({ error }) => {
          streamError = error instanceof Error ? error : new Error(String(error));
        },
        // The budget is checked where the money is spent: at the end of every
        // step, against what the run has actually used. Over the ceiling the
        // stream is aborted, and the partial answer is kept.
        onStepEnd: (step) => {
          steps += 1;
          tokensIn += usageCount(step.usage.inputTokens);
          tokensOut += usageCount(step.usage.outputTokens);
          lastFinish = String(step.finishReason);
          const ceiling = options.budget?.ceilingUsd;
          if (ceiling === undefined || budgetAborted) return;
          if (costOf(price, { in: tokensIn, out: tokensOut }) > ceiling) {
            budgetAborted = true;
            controller.abort();
          }
        },
      });

      let text = "";
      try {
        for await (const delta of result.textStream) {
          emitted = true;
          text += delta;
          options.onText?.(delta);
        }
      } catch (error) {
        if (!budgetAborted && !stopped) throw error;
      }
      if (streamError && !budgetAborted && !stopped) throw streamError;
      if (stopped) {
        // Keep whatever reached the screen, and say plainly that a person
        // stopped it rather than letting it read as an answer.
        const tokens = { in: tokensIn, out: tokensOut };
        recordMessage(db, { conversationId, role: "assistant", content: text, model: ref });
        finishRun(db, runId, { status: "error", role, model: ref, error: "stopped by the user" });
        options.onEvent?.({ type: "stopped", runId });
        return {
          text,
          model: ref,
          runId,
          conversationId,
          steps,
          toolCalls: hostTools.verdicts.map((entry) => ({
            tool: entry.tool,
            status: entry.status,
            rule: entry.verdict.rule,
            approvedBy: entry.approvedBy,
          })),
          stoppedBy: "model",
          tokens,
          costUsd: costOf(price, tokens),
        };
      }

      const tokens = { in: tokensIn, out: tokensOut };
      const costUsd = costOf(price, tokens);
      const stoppedBy: StopReason = budgetAborted
        ? "budget"
        : steps >= maxSteps && lastFinish === "tool-calls"
          ? "steps"
          : "model";
      const toolCalls = hostTools.verdicts.map((entry) => ({
        tool: entry.tool,
        status: entry.status,
        rule: entry.verdict.rule,
        approvedBy: entry.approvedBy,
      }));
      for (const entry of hostTools.verdicts) {
        options.onEvent?.({
          type: "tool",
          tool: entry.tool,
          decision: entry.verdict.decision,
          status: entry.status,
          rule: entry.verdict.rule,
        });
      }

      recordMessage(db, {
        conversationId,
        role: "assistant",
        content: text,
        model: ref,
        tokensIn: tokens.in,
        tokensOut: tokens.out,
      });
      finishRun(db, runId, {
        status: "ok",
        model: ref,
        role,
        steps,
        tokensIn: tokens.in,
        tokensOut: tokens.out,
        stoppedBy,
        costUsd,
      });

      // Fold the older part of the conversation into the summary once it has
      // grown past the threshold. It runs after the answer, never before it, and
      // a failure here costs a longer prompt next time rather than a lost turn.
      if (options.memory !== false) {
        void maybeSummarise({
          db,
          config,
          conversationId,
          ...(options.secrets ? { secrets: options.secrets } : {}),
          ...(options.modelOptions ? { modelOptions: options.modelOptions } : {}),
        }).catch(() => undefined);
      }

      return { text, model: ref, runId, conversationId, steps, toolCalls, stoppedBy, tokens, costUsd };
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      lastError = new Error(redact(raw));
      // Once text has reached the user, a silent restart would be a lie.
      if (emitted) break;
      const asked = retryWaitMs(error);
      if (asked !== null && !next && !waitedForLast && !stopped) {
        waitedForLast = true;
        const waitMs = plannedWaitMs(asked);
        options.onEvent?.({
          type: "waiting",
          provider: ref,
          askedMs: asked,
          waitMs,
          attempt: attempts,
          attempts: queue.length + 1,
        });
        await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
        if (stopped) break;
        queue.push(ref);
        continue;
      }
      if (next) options.onEvent?.({ type: "fallback", from: ref, to: next, error: lastError.message });
    }
  }

  const reason = lastError?.message ?? "no model answered";
  finishRun(db, runId, { status: "error", role, error: reason });
  // The attempt count is part of the message on purpose: "it failed" is a
  // different thing to read than "it failed after four attempts, one of them a
  // wait the provider asked for".
  const counted = attempts > 1 ? `${reason} (${attempts} attempts)` : reason;
  throw new Error(counted);
}
