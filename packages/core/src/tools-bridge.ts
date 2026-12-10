/**
 * Where a tool definition becomes something the model can call, and where the
 * policy engine, the approval card and the audit trail are attached. One place,
 * so no tool can skip a tier, and the model never sees a tool that bypasses it.
 *
 * Two tools are special here rather than in the registry. `agent.spawn` is
 * executed by the runner, because the caps and the child run live there. And a
 * run can be handed a narrower set of tools, which is how a sub-agent is bounded.
 */
import { tool as aiTool, type ToolSet } from "ai";
import type { PolicyVerdict, ToolCallStatus, ToolTier } from "@eva/protocol";
import { TOOL_DEFINITIONS, ToolError, evaluate, type PolicyContext, type SpawnInput } from "@eva/tools";

export type ApprovalRequest = {
  tool: string;
  input: unknown;
  tier: ToolTier;
  rule: string;
  reason: string;
  /** Set when the call comes from a child run, so the card can name the child. */
  childRunId?: string;
  /** The job the child was given, so the card is about work and not just argv. */
  job?: string;
};

export type ApprovalAnswer = { approved: boolean; by: string };

export type Approver = (request: ApprovalRequest) => Promise<ApprovalAnswer>;

export type AuditEntry = {
  tool: string;
  input: unknown;
  output: unknown;
  status: ToolCallStatus;
  durationMs: number;
  approvedBy: string | null;
  tier: ToolTier;
  reason: string;
};

/** Where a run sits in the tree, handed to the spawn handler. */
export type SpawnOrigin = {
  /** The run that is making the call. */
  runId: string;
  /** The top-level run this whole job belongs to. */
  jobId: string;
  /** 0 for the top-level run, 1 for its children. */
  depth: number;
  /** Job hashes already used in this lineage, so a child cannot re-ask itself. */
  lineage: string[];
};

export type SpawnHandler = (request: SpawnInput, origin: SpawnOrigin) => Promise<unknown>;

/**
 * A tool whose work lives in the runner: memory and wakes need the database,
 * spawn needs the run tree. Keyed by tool name, so the bridge stays one loop
 * and every such tool still goes through the tier table first.
 */
export type ToolHandler = (input: unknown) => Promise<unknown>;

export type HostToolOptions = {
  policy: PolicyContext;
  approve: Approver;
  audit: (entry: AuditEntry) => void;
  /** Ceiling for a shell call. */
  timeoutMs: number;
  /** Narrow the set to these names. Absent means every registered tool. */
  enabledTools?: string[];
  /** Executes `agent.spawn`. Without one, that tool refuses and says why. */
  spawn?: SpawnHandler;
  /** Executors for the runner-side tools, by tool name. */
  handlers?: Record<string, ToolHandler>;
  /**
   * Called when a tool actually starts and when it returns, so a surface can
   * show `acting` while work is happening rather than only afterwards. The
   * audit trail is still the record; this is only for what is on screen.
   */
  notify?: (event: { phase: "start" | "end"; tool: string; status?: ToolCallStatus }) => void;
  /** Where this run sits, passed through to the spawn handler. */
  origin?: SpawnOrigin;
};

export type HostTools = {
  tools: ToolSet;
  /** Every verdict this run produced, in order, for the CLI footer and tests. */
  verdicts: Array<{
    tool: string;
    verdict: PolicyVerdict;
    status: ToolCallStatus;
    approvedBy: string | null;
  }>;
};

export function createHostTools(options: HostToolOptions): HostTools {
  const tools: ToolSet = {};
  const verdicts: HostTools["verdicts"] = [];
  const enabled = options.enabledTools ? new Set(options.enabledTools) : undefined;
  const handlers: Record<string, ToolHandler> = { ...options.handlers };
  if (options.spawn) {
    const spawn = options.spawn;
    handlers["agent.spawn"] = (input) =>
      spawn(
        input as SpawnInput,
        options.origin ?? { runId: "", jobId: "", depth: 0, lineage: [] },
      );
  }

  for (const definition of TOOL_DEFINITIONS) {
    if (enabled && !enabled.has(definition.name)) continue;

    tools[definition.name] = aiTool({
      description: definition.description,
      inputSchema: definition.schema,
      execute: async (input: unknown) => {
        const started = performance.now();
        const verdict = evaluate(definition.name, (input ?? {}) as Record<string, unknown>, options.policy);
        const finish = (status: ToolCallStatus, output: unknown, approvedBy: string | null) => {
          const entry: AuditEntry = {
            tool: definition.name,
            input,
            output,
            status,
            durationMs: Math.round(performance.now() - started),
            approvedBy,
            tier: verdict.tier,
            reason: verdict.reason,
          };
          options.audit(entry);
          verdicts.push({ tool: definition.name, verdict, status, approvedBy });
        };

        if (verdict.decision === "deny") {
          finish("denied", null, null);
          throw new ToolError(
            `${definition.name} was refused by policy (${verdict.rule}): ${verdict.reason}`,
            "refused",
          );
        }

        let approvedBy: string | null = null;
        if (verdict.decision === "ask") {
          // A child's approver is the parent's, wrapped by the runner, so the
          // card can name the child run and the job. The bridge just asks.
          const answer = await options.approve({
            tool: definition.name,
            input,
            tier: verdict.tier,
            rule: verdict.rule,
            reason: verdict.reason,
          });
          if (!answer.approved) {
            finish("denied", null, answer.by);
            throw new ToolError(
              `${definition.name} was denied at the approval step (${verdict.rule}). Nothing ran.`,
              "refused",
            );
          }
          approvedBy = answer.by;
        }

        options.notify?.({ phase: "start", tool: definition.name });
        try {
          const output = definition.runnerExecuted
            ? await runInRunner(definition.name, handlers, input)
            : await definition.run(input as never, {
                workspaceRoot: options.policy.workspaceRoot,
                timeoutMs: options.timeoutMs,
              });
          finish("ok", output, approvedBy);
          options.notify?.({ phase: "end", tool: definition.name, status: "ok" });
          return output;
        } catch (error) {
          // A refusal is not a failure: the run continues and the model is told
          // no, and the row says `denied` so "why did it not do the thing" is a
          // query rather than a guess.
          const refused = error instanceof ToolError && error.kind === "refused";
          finish(refused ? "denied" : "error", { error: (error as Error).message }, approvedBy);
          options.notify?.({
            phase: "end",
            tool: definition.name,
            status: refused ? "denied" : "error",
          });
          throw error instanceof ToolError ? error : new ToolError((error as Error).message, "failed");
        }
      },
    });
  }

  return { tools, verdicts };
}

async function runInRunner(
  name: string,
  handlers: Record<string, ToolHandler>,
  input: unknown,
): Promise<unknown> {
  const handler = handlers[name];
  if (!handler) {
    throw new ToolError(
      `${name} has no executor in this build: the runner wires it, and this call came from a path that did not. Nothing ran.`,
      "refused",
    );
  }
  return handler(input);
}
