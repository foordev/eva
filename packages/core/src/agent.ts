/**
 * The agent: one prompt in, a streamed answer out, with the tool loop, the
 * policy engine and the audit trail in between. Provider fallback is here too,
 * in our code rather than in the SDK's error path, because the SDK's retry
 * classification is not the same on every runtime.
 */
import { isStepCount, streamText } from "ai";
import { createRedactor, roleChain, type EvaConfig } from "@eva/config";
import {
  createConversation,
  finishRun,
  recordMessage,
  recordToolCall,
  startRun,
  type EvaDatabase,
} from "@eva/memory";
import type { SecretStore } from "@eva/secrets";
import type { PolicyContext } from "@eva/tools";
import { resolveModel, type ModelOptions } from "./models";
import { SYSTEM_PROMPT } from "./prompt";
import { createHostTools, type Approver, type AuditEntry } from "./tools-bridge";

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
};

export type AgentEvent =
  | { type: "fallback"; from: string; to: string; error: string }
  | { type: "tool"; tool: string; decision: string; status: string; rule: string }
  | { type: "run"; runId: string };

export type AskResult = {
  text: string;
  model: string;
  runId: string;
  conversationId: string;
  steps: number;
  toolCalls: Array<{ tool: string; status: string; rule: string; approvedBy: string | null }>;
};

export async function ask(options: AskOptions, prompt: string): Promise<AskResult> {
  const { config, db } = options;
  const conversationId = options.conversationId ?? createConversation(db, options.policy.channel, prompt.slice(0, 60));
  recordMessage(db, { conversationId, role: "user", content: prompt });

  const role = options.role ?? "chat";
  const runId = startRun(db, conversationId, { role, parentRunId: options.parentRunId });
  options.onEvent?.({ type: "run", runId });

  // A provider error can echo the request back, headers included. Nothing that
  // reaches the log, the run row or the fallback event passes through unscrubbed.
  const redact = createRedactor(config, options.secrets);

  const chain = roleChain(config, role);
  let lastError: Error | undefined;

  for (const [index, ref] of chain.entries()) {
    const next = chain[index + 1];
    const hostTools = createHostTools({
      policy: options.policy,
      approve: options.approve,
      timeoutMs: config.shell.timeoutMs,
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
    try {
      const { model } = resolveModel(ref, config, { ...options.modelOptions, secrets: options.secrets });
      // The SDK reports a provider failure through onError and ends the text
      // stream quietly, so without this a dead provider would look like an empty
      // answer recorded as a success.
      let streamError: Error | undefined;
      const result = streamText({
        model,
        system: SYSTEM_PROMPT,
        prompt,
        tools: hostTools.tools,
        stopWhen: isStepCount(config.loop.maxSteps),
        onError: ({ error }) => {
          streamError = error instanceof Error ? error : new Error(String(error));
        },
      });

      let text = "";
      for await (const delta of result.textStream) {
        emitted = true;
        text += delta;
        options.onText?.(delta);
      }
      if (streamError) throw streamError;

      const usage = await result.usage;
      const steps = (await result.steps).length;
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
        tokensIn: usage.inputTokens ?? null,
        tokensOut: usage.outputTokens ?? null,
      });
      finishRun(db, runId, {
        status: "ok",
        model: ref,
        role,
        steps,
        tokensIn: usage.inputTokens ?? 0,
        tokensOut: usage.outputTokens ?? 0,
      });

      return { text, model: ref, runId, conversationId, steps, toolCalls };
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      lastError = new Error(redact(raw));
      // Once text has reached the user, a silent restart would be a lie.
      if (emitted) break;
      if (next) options.onEvent?.({ type: "fallback", from: ref, to: next, error: lastError.message });
    }
  }

  finishRun(db, runId, { status: "error", role, error: lastError?.message ?? "no model answered" });
  throw lastError ?? new Error("no model in the chain answered");
}
