/**
 * Where a tool definition becomes something the model can call, and where the
 * policy engine, the approval card and the audit trail are attached. One place,
 * so no tool can skip a tier, and the model never sees a tool that bypasses it.
 */
import { tool as aiTool, type ToolSet } from "ai";
import type { PolicyVerdict, ToolCallStatus, ToolTier } from "@eva/protocol";
import { TOOL_DEFINITIONS, ToolError, evaluate, type PolicyContext } from "@eva/tools";

export type ApprovalRequest = {
  tool: string;
  input: unknown;
  tier: ToolTier;
  rule: string;
  reason: string;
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

export type HostToolOptions = {
  policy: PolicyContext;
  approve: Approver;
  audit: (entry: AuditEntry) => void;
  /** Ceiling for a shell call. */
  timeoutMs: number;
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

  for (const definition of TOOL_DEFINITIONS) {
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

        try {
          const output = await definition.run(input as never, {
            workspaceRoot: options.policy.workspaceRoot,
            timeoutMs: options.timeoutMs,
          });
          finish("ok", output, approvedBy);
          return output;
        } catch (error) {
          finish("error", { error: (error as Error).message }, approvedBy);
          throw error instanceof ToolError
            ? error
            : new ToolError((error as Error).message, "failed");
        }
      },
    });
  }

  return { tools, verdicts };
}
