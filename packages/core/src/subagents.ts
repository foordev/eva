/**
 * The sub-agent layer: `agent.spawn` from the parent's point of view, and a
 * bounded child run behind it.
 *
 * Three rules shape everything here.
 *  - The parent names a job and a role, never a model, and the role is one the
 *    config allows. A cheap worker cannot promote itself.
 *  - Caps refuse rather than warn. Every refusal is a `ToolError` with kind
 *    "refused", which the bridge records as a denied row naming the cap, so the
 *    question "why did it not do the thing" is a query and not a guess.
 *  - The child returns a result, not a transcript. Over the cap the full text
 *    goes to a file and the summary carries the path, so a 200 KB scrape never
 *    becomes 200 KB of parent context.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { EvaConfig } from "@eva/config";
import {
  countChildrenForJob,
  countRunningChildren,
  createConversation,
  hasLineageJob,
  newRunId,
  spendForJob,
  spendSince,
  type EvaDatabase,
} from "@eva/memory";
import type { SecretStore } from "@eva/secrets";
import { KNOWN_TOOLS, ToolError, type PolicyContext, type SpawnInput } from "@eva/tools";
import { ask, type AgentEvent, type StopReason } from "./agent";
import type { ModelOptions } from "./models";
import { CHILD_PROMPT } from "./prompt";
import type { ApprovalRequest, Approver, SpawnOrigin } from "./tools-bridge";

/** What a parent reads. The child's transcript stays in SQLite, linked by run. */
export type SubAgentResult = {
  /** What the parent reads, capped at `subagents.maxResultChars`. */
  summary: string;
  /** Workspace paths, when the output did not fit the cap. */
  files: string[];
  /** How much work it did, for the parent's judgement. */
  toolCalls: number;
  tokens: { in: number; out: number };
  costUsd: number;
  stoppedBy: "model" | "steps" | "budget" | "denied";
  /** The child's run id, so the parent's spawn row points at something real. */
  runId: string;
};

export type SpawnDeps = {
  config: EvaConfig;
  db: EvaDatabase;
  /** The parent's approver. A child never has one of its own. */
  approve: Approver;
  policy: PolicyContext;
  secrets?: SecretStore;
  modelOptions?: ModelOptions;
  onEvent?: (event: AgentEvent) => void;
  /** Where an oversized result is written. Default `~/.eva/subagents`. */
  resultDir?: string;
};

/** Below this there is no point starting a child, so the spawn is refused. */
const SPEND_FLOOR_USD = 0.001;

/** Midnight local time, as ISO. The day ceiling is a calendar day, not 24h. */
export function startOfDayIso(now: Date = new Date()): string {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start.toISOString();
}

/**
 * The lineage hash: the same job text on the same role, twice in one job, is a
 * cycle rather than work, so the second one is refused. Case and surrounding
 * whitespace are ignored, because a child re-asking the same question rarely
 * spells it the same way.
 */
export function jobHash(job: string, role: string): string {
  return createHash("sha256").update(`${job.trim().toLowerCase()}|${role}`).digest("hex").slice(0, 16);
}

const refuse = (cap: string, message: string): ToolError =>
  new ToolError(`${message} (cap: ${cap})`, "refused");

/**
 * The child's tool set. Narrowed by the request when it asks for one, and
 * always without `agent.spawn` at the last allowed depth, so recursion is
 * impossible by construction rather than by a check someone could argue with.
 */
function childTools(requested: string[] | undefined, atMaxDepth: boolean): string[] {
  if (requested) {
    const unknown = requested.filter((name) => !(KNOWN_TOOLS as readonly string[]).includes(name));
    if (unknown.length > 0) {
      throw refuse("subagent.tools", `agent.spawn was asked for tools that are not in the registry: ${unknown.join(", ")}`);
    }
  }
  const wanted = requested ?? [...KNOWN_TOOLS];
  return wanted.filter((name) => !(atMaxDepth && name === "agent.spawn"));
}

export async function spawnSubAgent(
  deps: SpawnDeps,
  request: SpawnInput,
  origin: SpawnOrigin,
): Promise<SubAgentResult> {
  const caps = deps.config.subagents;
  const job = (request.job ?? "").trim();
  if (!job) throw refuse("subagent.job", "agent.spawn needs a job: the child only knows what the job says.");

  const role = request.role ?? caps.workerRole;
  const roleAllowed = role === caps.workerRole || caps.escalatedRoles.includes(role);
  if (!roleAllowed) {
    const others = caps.escalatedRoles.length > 0 ? `, and ${caps.escalatedRoles.join(", ")}` : "";
    throw refuse(
      "subagent.role",
      `Role "${role}" is not one a sub-agent may run on. Config allows ${caps.workerRole}${others}.`,
    );
  }

  const childDepth = origin.depth + 1;
  if (childDepth > caps.maxDepth) {
    throw refuse(
      "subagent.depth",
      `This run is already at depth ${origin.depth} and maxDepth is ${caps.maxDepth}, so it cannot spawn another agent.`,
    );
  }

  const hash = jobHash(job, role);
  if (origin.lineage.includes(hash) || hasLineageJob(deps.db, origin.jobId, hash)) {
    throw refuse(
      "subagent.cycle",
      `This job has already been spawned on role "${role}" in this job, so it is a cycle and was refused.`,
    );
  }

  const daySpent = spendSince(deps.db, startOfDayIso());
  if (daySpent >= caps.daySpendCeilingUsd) {
    throw refuse(
      "subagent.day-spend",
      `The day's spend has reached $${daySpent.toFixed(4)} against a $${caps.daySpendCeilingUsd} ceiling, so no agent may start.`,
    );
  }

  const jobSpent = spendForJob(deps.db, origin.jobId);
  const remaining = caps.jobSpendCeilingUsd - jobSpent;
  if (remaining < SPEND_FLOOR_USD) {
    throw refuse(
      "subagent.job-spend",
      `This job has spent $${jobSpent.toFixed(4)} of its $${caps.jobSpendCeilingUsd} ceiling, so there is nothing left to start an agent with.`,
    );
  }

  const perJob = countChildrenForJob(deps.db, origin.jobId);
  if (perJob >= caps.maxPerJob) {
    throw refuse(
      "subagent.per-job",
      `This job has already spawned ${perJob} agents and the cap is ${caps.maxPerJob}.`,
    );
  }

  const running = countRunningChildren(deps.db);
  if (running >= caps.maxConcurrent) {
    throw refuse(
      "subagent.concurrent",
      `${running} agents are already running and the cap is ${caps.maxConcurrent}. Try again when one finishes.`,
    );
  }

  const atMaxDepth = childDepth >= caps.maxDepth;
  const tools = childTools(request.tools, atMaxDepth);
  const childRunId = newRunId();

  // The same tier table, tightened the way config says for children: a child's
  // medium call asks even at the keyboard. Not a second table, one setting.
  const childPolicy: PolicyContext = { ...deps.policy, mediumAtKeyboard: caps.childMediumAtKeyboard };

  // A child cannot approve anything. Every card is the parent's card, and it
  // names the child run and the job so the answer is about work, not argv.
  const childApprove: Approver = (card: ApprovalRequest) =>
    deps.approve({ ...card, childRunId, job: job.slice(0, 400) });

  deps.onEvent?.({ type: "spawn", runId: childRunId, job: job.slice(0, 120), depth: childDepth });

  const conversationId = createConversation(deps.db, "subagent", job.slice(0, 60));
  const result = await ask(
    {
      config: deps.config,
      db: deps.db,
      approve: childApprove,
      policy: childPolicy,
      ...(deps.secrets ? { secrets: deps.secrets } : {}),
      ...(deps.modelOptions ? { modelOptions: deps.modelOptions } : {}),
      ...(deps.onEvent ? { onEvent: deps.onEvent } : {}),
      conversationId,
      runId: childRunId,
      role,
      parentRunId: origin.runId,
      tools,
      system: CHILD_PROMPT,
      job: { id: origin.jobId, depth: childDepth, lineage: [...origin.lineage, hash] },
      jobHash: hash,
      budget: { ceilingUsd: remaining },
      channel: "subagent",
      // The job text is the whole brief. A child does not inherit the parent's
      // conversation, its facts or its summary, so what it knows is exactly what
      // it was told, which is what makes its answer checkable against the job.
      memory: false,
      ...(request.maxSteps ? { maxSteps: request.maxSteps } : {}),
      ...(atMaxDepth ? {} : { spawn: (next: SpawnInput, nextOrigin: SpawnOrigin) => spawnSubAgent(deps, next, nextOrigin) }),
    },
    job,
  );

  const raw = result.text.trim();
  const cap = caps.maxResultChars;
  const files: string[] = [];
  let summary = raw;

  if (raw.length > cap) {
    const dir = deps.resultDir ?? join(homedir(), ".eva", "subagents");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${childRunId}.md`);
    writeFileSync(path, raw, "utf8");
    files.push(path);
    summary = `${raw.slice(0, cap)}\n\n[truncated: ${raw.length} characters. Full result written to ${path}]`;
  }

  return {
    summary,
    files,
    toolCalls: result.toolCalls.length,
    tokens: result.tokens,
    costUsd: result.costUsd,
    stoppedBy: result.stoppedBy as SubAgentResult["stoppedBy"],
    runId: childRunId,
  };
}

/** A spawn handler bound to one runner, for `ask({ spawn })`. */
export function createSpawnHandler(deps: SpawnDeps) {
  return (request: SpawnInput, origin: SpawnOrigin) => spawnSubAgent(deps, request, origin);
}

export type { StopReason };
