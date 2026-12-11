/**
 * SQLite on the laptop. The database is also the audit log: anything that
 * happened shows up here as a row, and a run can be reconstructed afterwards.
 *
 * bun:sqlite is built into the runtime, so there is no native module to build.
 */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type EvaDatabase = Database;

const MIGRATIONS: string[] = [
  `
  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    channel TEXT NOT NULL,
    title TEXT,
    created_at TEXT NOT NULL,
    last_message_at TEXT
  );
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    model TEXT,
    tokens_in INTEGER,
    tokens_out INTEGER,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    started_at TEXT NOT NULL,
    ended_at TEXT,
    status TEXT NOT NULL,
    model TEXT,
    steps INTEGER NOT NULL DEFAULT 0,
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    error TEXT
  );
  CREATE TABLE IF NOT EXISTS tool_calls (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES runs(id),
    tool TEXT NOT NULL,
    input_json TEXT NOT NULL,
    output_json TEXT,
    status TEXT NOT NULL,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    approved_by TEXT,
    tier TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS approvals (
    id TEXT PRIMARY KEY,
    tool_call_id TEXT NOT NULL,
    requested_at TEXT NOT NULL,
    decided_at TEXT,
    decision TEXT,
    by TEXT,
    channel TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS secrets_log (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    action TEXT NOT NULL,
    surface TEXT NOT NULL,
    tier TEXT NOT NULL,
    rule TEXT NOT NULL,
    approved_by TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS messages_conversation ON messages(conversation_id, created_at);
  CREATE INDEX IF NOT EXISTS tool_calls_run ON tool_calls(run_id);
  CREATE TABLE IF NOT EXISTS facts (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    source TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS facts_fts USING fts5(text, kind, content='facts', content_rowid='rowid');
  CREATE TRIGGER IF NOT EXISTS facts_ai AFTER INSERT ON facts BEGIN
    INSERT INTO facts_fts(rowid, text, kind) VALUES (new.rowid, new.text, new.kind);
  END;
  CREATE TRIGGER IF NOT EXISTS facts_ad AFTER DELETE ON facts BEGIN
    INSERT INTO facts_fts(facts_fts, rowid, text, kind) VALUES ('delete', old.rowid, old.text, old.kind);
  END;
  CREATE TRIGGER IF NOT EXISTS facts_au AFTER UPDATE ON facts BEGIN
    INSERT INTO facts_fts(facts_fts, rowid, text, kind) VALUES ('delete', old.rowid, old.text, old.kind);
    INSERT INTO facts_fts(rowid, text, kind) VALUES (new.rowid, new.text, new.kind);
  END;
  CREATE TABLE IF NOT EXISTS wakes (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    prompt TEXT NOT NULL,
    due_at TEXT,
    interval_minutes INTEGER,
    condition TEXT,
    conversation_id TEXT,
    channel TEXT NOT NULL DEFAULT 'cli',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    next_due_at TEXT,
    fired_at TEXT,
    run_id TEXT,
    late_by_seconds INTEGER,
    note TEXT
  );
  CREATE INDEX IF NOT EXISTS wakes_due ON wakes(status, next_due_at);
  `,
];

export function openDatabase(path: string): EvaDatabase {
  const file = path === ":memory:" ? path : path;
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  migrate(db);
  return db;
}

/**
 * Columns added after a table shipped. `CREATE TABLE IF NOT EXISTS` cannot add
 * one to a database that already exists, so each is added once, in place.
 */
const ADDED_COLUMNS: Array<{ table: string; column: string; ddl: string }> = [
  // Which role answered, so cost per role and per child is attributable.
  { table: "runs", column: "role", ddl: "role TEXT" },
  // Set on a child run: the run that spawned it.
  { table: "runs", column: "parent_run_id", ddl: "parent_run_id TEXT" },
  // Set when a cap stopped the run rather than the model finishing.
  { table: "runs", column: "stopped_by", ddl: "stopped_by TEXT" },
  // The top-level run this one belongs to. A child's children carry the same
  // id, so "children per job" is one column rather than a walk up the tree.
  { table: "runs", column: "job_id", ddl: "job_id TEXT" },
  // A hash of the job text and role, so the same job cannot be re-asked twice
  // inside one lineage.
  { table: "runs", column: "job_hash", ddl: "job_hash TEXT" },
  // What the run cost, from the prices in config. Sums to a day and a job.
  { table: "runs", column: "cost_usd", ddl: "cost_usd REAL" },
  // The rolling summary of a conversation, and the rowid it covers up to.
  { table: "conversations", column: "summary", ddl: "summary TEXT" },
  { table: "conversations", column: "summary_upto", ddl: "summary_upto INTEGER NOT NULL DEFAULT 0" },
];

export function migrate(db: EvaDatabase): void {
  for (const statement of MIGRATIONS) db.exec(statement);
  for (const { table, column, ddl } of ADDED_COLUMNS) {
    const columns = db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!columns.some((existing) => existing.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    }
  }
}

const now = (): string => new Date().toISOString();
const id = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`;

export type RunStatus = "running" | "ok" | "error";

export function createConversation(db: EvaDatabase, channel: string, title?: string): string {
  const conversationId = id("conv");
  db.query(
    "INSERT INTO conversations (id, channel, title, created_at, last_message_at) VALUES (?, ?, ?, ?, ?)",
  ).run(conversationId, channel, title ?? null, now(), now());
  return conversationId;
}

/** Mint a run id before the run starts, so a caller can name it in advance. */
export function newRunId(): string {
  return id("run");
}

export function startRun(
  db: EvaDatabase,
  conversationId: string,
  options: { role?: string; parentRunId?: string; jobId?: string; jobHash?: string; runId?: string } = {},
): string {
  const runId = options.runId ?? id("run");
  db.query(
    `INSERT INTO runs (id, conversation_id, started_at, status, role, parent_run_id, job_id, job_hash)
     VALUES (?, ?, ?, 'running', ?, ?, ?, ?)`,
  ).run(
    runId,
    conversationId,
    now(),
    options.role ?? null,
    options.parentRunId ?? null,
    options.jobId ?? runId,
    options.jobHash ?? null,
  );
  return runId;
}

export function finishRun(
  db: EvaDatabase,
  runId: string,
  patch: {
    status: RunStatus;
    model?: string;
    role?: string;
    steps?: number;
    tokensIn?: number;
    tokensOut?: number;
    error?: string;
    stoppedBy?: string;
    costUsd?: number;
  },
): void {
  db.query(
    `UPDATE runs SET ended_at = ?, status = ?, model = COALESCE(?, model), role = COALESCE(?, role),
       steps = COALESCE(?, steps), tokens_in = COALESCE(?, tokens_in), tokens_out = COALESCE(?, tokens_out),
       error = ?, stopped_by = COALESCE(?, stopped_by), cost_usd = COALESCE(?, cost_usd)
     WHERE id = ?`,
  ).run(
    now(),
    patch.status,
    patch.model ?? null,
    patch.role ?? null,
    patch.steps ?? null,
    patch.tokensIn ?? null,
    patch.tokensOut ?? null,
    patch.error ?? null,
    patch.stoppedBy ?? null,
    patch.costUsd ?? null,
    runId,
  );
}

export function recordMessage(
  db: EvaDatabase,
  message: {
    conversationId: string;
    role: "user" | "assistant" | "tool";
    content: string;
    model?: string | null;
    tokensIn?: number | null;
    tokensOut?: number | null;
  },
): string {
  const messageId = id("msg");
  db.query(
    `INSERT INTO messages (id, conversation_id, role, content, model, tokens_in, tokens_out, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    messageId,
    message.conversationId,
    message.role,
    message.content,
    message.model ?? null,
    message.tokensIn ?? null,
    message.tokensOut ?? null,
    now(),
  );
  db.query("UPDATE conversations SET last_message_at = ? WHERE id = ?").run(now(), message.conversationId);
  return messageId;
}

export function recordToolCall(
  db: EvaDatabase,
  call: {
    runId: string;
    tool: string;
    input: unknown;
    output: unknown;
    status: "ok" | "error" | "denied" | "expired";
    durationMs: number;
    approvedBy?: string | null;
    tier: string;
    reason: string;
  },
): string {
  const callId = id("call");
  db.query(
    `INSERT INTO tool_calls (id, run_id, tool, input_json, output_json, status, duration_ms, approved_by, tier, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    callId,
    call.runId,
    call.tool,
    JSON.stringify(call.input ?? null),
    call.output === undefined ? null : JSON.stringify(call.output),
    call.status,
    call.durationMs,
    call.approvedBy ?? null,
    call.tier,
    call.reason,
    now(),
  );
  return callId;
}

export function recordApproval(
  db: EvaDatabase,
  approval: {
    toolCallId: string;
    decision: "approved" | "denied" | "expired";
    by: string;
    channel: string;
    requestedAt?: string;
  },
): string {
  const approvalId = id("appr");
  db.query(
    "INSERT INTO approvals (id, tool_call_id, requested_at, decided_at, decision, by, channel) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    approvalId,
    approval.toolCallId,
    approval.requestedAt ?? now(),
    now(),
    approval.decision,
    approval.by,
    approval.channel,
  );
  return approvalId;
}

export function toolCallsForRun(db: EvaDatabase, runId: string) {
  return db
    .query("SELECT tool, status, tier, reason, approved_by, input_json FROM tool_calls WHERE run_id = ? ORDER BY created_at")
    .all(runId) as Array<{
    tool: string;
    status: string;
    tier: string;
    reason: string;
    approved_by: string | null;
    input_json: string;
  }>;
}

/**
 * A secret change, never the value. The design routes this through the same
 * policy engine as any tool call; until `secrets.write` is a tool, the tier and
 * rule are recorded here so the row still explains itself.
 */
export function recordSecretChange(
  db: EvaDatabase,
  change: {
    name: string;
    action: "set" | "delete";
    surface: "cli" | "ui";
    tier?: string;
    rule?: string;
    approvedBy?: string | null;
  },
): string {
  const secretId = id("sec");
  db.query(
    `INSERT INTO secrets_log (id, name, action, surface, tier, rule, approved_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    secretId,
    change.name,
    change.action,
    change.surface,
    change.tier ?? "high",
    change.rule ?? "secrets.write",
    change.approvedBy ?? `${change.surface}:keyboard`,
    now(),
  );
  return secretId;
}

export function secretsLog(db: EvaDatabase, limit = 20) {
  return db
    .query("SELECT name, action, surface, tier, rule, approved_by, created_at FROM secrets_log ORDER BY created_at DESC LIMIT ?")
    .all(limit) as Array<{
    name: string;
    action: string;
    surface: string;
    tier: string;
    rule: string;
    approved_by: string | null;
    created_at: string;
  }>;
}

export function runsSummary(db: EvaDatabase, limit = 10) {
  return db
    .query(
      `SELECT id, status, role, model, steps, parent_run_id, job_id, stopped_by, cost_usd,
              tokens_in, tokens_out, started_at, ended_at
       FROM runs ORDER BY started_at DESC LIMIT ?`,
    )
    .all(limit) as Array<{
    id: string;
    status: string;
    role: string | null;
    model: string | null;
    steps: number;
    parent_run_id: string | null;
    job_id: string | null;
    stopped_by: string | null;
    cost_usd: number | null;
    tokens_in: number;
    tokens_out: number;
    started_at: string;
    ended_at: string | null;
  }>;
}

/**
 * The cap counters. Each one is a query rather than a number held in memory, so
 * a restart does not reset a budget and "why was this refused" has an answer
 * that outlives the process.
 */
export function countRunningChildren(db: EvaDatabase): number {
  const row = db
    .query("SELECT count(*) AS n FROM runs WHERE parent_run_id IS NOT NULL AND status = 'running'")
    .get() as { n: number };
  return row.n;
}

export function countChildrenForJob(db: EvaDatabase, jobId: string): number {
  const row = db
    .query("SELECT count(*) AS n FROM runs WHERE job_id = ? AND parent_run_id IS NOT NULL")
    .get(jobId) as { n: number };
  return row.n;
}

export function spendForJob(db: EvaDatabase, jobId: string): number {
  const row = db.query("SELECT COALESCE(sum(cost_usd), 0) AS usd FROM runs WHERE job_id = ?").get(jobId) as {
    usd: number;
  };
  return row.usd;
}

/** Spend since an ISO timestamp, for the day ceiling. */
export function spendSince(db: EvaDatabase, sinceIso: string): number {
  const row = db
    .query("SELECT COALESCE(sum(cost_usd), 0) AS usd FROM runs WHERE started_at >= ?")
    .get(sinceIso) as { usd: number };
  return row.usd;
}

/** Has this job text, on this role, already been spawned inside this job? */
export function hasLineageJob(db: EvaDatabase, jobId: string, jobHash: string): boolean {
  const row = db
    .query("SELECT count(*) AS n FROM runs WHERE job_id = ? AND job_hash = ?")
    .get(jobId, jobHash) as { n: number };
  return row.n > 0;
}

/**
 * Runs left open by a process that stopped: a crash, a lid close, a `kill -9`.
 * Nothing critical is held in memory here, so the fix is a sweep at start-up
 * rather than a shutdown hook that a dead battery never gets to run. A run that
 * was in flight becomes an error row that says so, instead of staying "running"
 * forever and making the audit trail lie.
 */
export function recoverInterruptedRuns(db: EvaDatabase): number {
  const result = db
    .query(
      `UPDATE runs SET status = 'error', stopped_by = 'interrupted', ended_at = ?,
         error = COALESCE(error, 'interrupted: the process stopped while this run was open')
       WHERE status = 'running'`,
    )
    .run(now());
  return result.changes;
}

/** A run and its children, for `eva runs` and for the tests. */
export function runWithChildren(db: EvaDatabase, runId: string) {
  return db
    .query(
      `SELECT id, parent_run_id, job_id, role, model, status, stopped_by, steps, cost_usd, started_at
       FROM runs WHERE id = ? OR parent_run_id = ? ORDER BY started_at`,
    )
    .all(runId, runId) as Array<{
    id: string;
    parent_run_id: string | null;
    job_id: string | null;
    role: string | null;
    model: string | null;
    status: string;
    stopped_by: string | null;
    steps: number;
    cost_usd: number | null;
    started_at: string;
  }>;
}

/** The last `limit` messages of a conversation, oldest first. */
export function recentMessageRows(
  db: EvaDatabase,
  conversationId: string,
  limit: number,
): Array<{ rowid: number; role: string; content: string; created_at: string }> {
  const rows = db
    .query(
      "SELECT rowid, role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY rowid DESC LIMIT ?",
    )
    .all(conversationId, limit) as Array<{
    rowid: number;
    role: string;
    content: string;
    created_at: string;
  }>;
  return rows.reverse();
}

/** Messages after a rowid, oldest first: the ones a summary has not covered yet. */
export function messageRowsAfter(
  db: EvaDatabase,
  conversationId: string,
  afterRowid: number,
  limit: number,
): Array<{ rowid: number; role: string; content: string }> {
  return db
    .query(
      "SELECT rowid, role, content FROM messages WHERE conversation_id = ? AND rowid > ? ORDER BY rowid LIMIT ?",
    )
    .all(conversationId, afterRowid, limit) as Array<{
    rowid: number;
    role: string;
    content: string;
  }>;
}

/**
 * Chats, newest first, with enough on each to recognise it.
 */
export function recentConversations(
  db: EvaDatabase,
  limit = 8,
): Array<{ id: string; title: string | null; channel: string; created_at: string; last_message_at: string | null; messages: number }> {
  return db
    .query(
      `SELECT c.id, c.title, c.channel, c.created_at, c.last_message_at,
              (SELECT count(*) FROM messages m WHERE m.conversation_id = c.id) AS messages
         FROM conversations c
        ORDER BY coalesce(c.last_message_at, c.created_at) DESC
        LIMIT ?`,
    )
    .all(limit) as Array<{
    id: string;
    title: string | null;
    channel: string;
    created_at: string;
    last_message_at: string | null;
    messages: number;
  }>;
}

/**
 * Delete a chat and everything that hung off it. Facts stay: what eva learned in
 * a conversation is not the conversation, and losing a preference because a chat
 * was tidied away would be its own kind of wrong.
 */
export function deleteConversation(db: EvaDatabase, conversationId: string): { messages: number; runs: number } {
  const runIds = db
    .query("SELECT id FROM runs WHERE conversation_id = ?")
    .all(conversationId) as Array<{ id: string }>;
  let toolCalls = 0;
  for (const run of runIds) {
    toolCalls += db.query("DELETE FROM tool_calls WHERE run_id = ?").run(run.id).changes;
  }
  const messages = db.query("DELETE FROM messages WHERE conversation_id = ?").run(conversationId).changes;
  const runs = db.query("DELETE FROM runs WHERE conversation_id = ?").run(conversationId).changes;
  db.query("DELETE FROM conversations WHERE id = ?").run(conversationId);
  void toolCalls;
  return { messages, runs };
}

export function countMessages(db: EvaDatabase, conversationId: string): number {
  return (
    db.query("SELECT count(*) AS n FROM messages WHERE conversation_id = ?").get(conversationId) as {
      n: number;
    }
  ).n;
}

export function getConversationSummary(
  db: EvaDatabase,
  conversationId: string,
): { summary: string; upto: number } {
  const row = db
    .query("SELECT summary, summary_upto FROM conversations WHERE id = ?")
    .get(conversationId) as { summary: string | null; summary_upto: number } | null;
  return { summary: row?.summary ?? "", upto: row?.summary_upto ?? 0 };
}

export function setConversationSummary(
  db: EvaDatabase,
  conversationId: string,
  summary: string,
  upto: number,
): void {
  db.query("UPDATE conversations SET summary = ?, summary_upto = ? WHERE id = ?").run(
    summary,
    upto,
    conversationId,
  );
}

export {
  FACT_KINDS,
  countFacts,
  forgetFact,
  forgetMatching,
  listFacts,
  recentFacts,
  rememberFact,
  searchFacts,
  type Fact,
  type FactKind,
  getFact,
  updateFact,
} from "./facts";
export { renderKnowledge } from "./knowledge";
export {
  WAKE_KINDS,
  cancelWake,
  claimWake,
  completeWake,
  createWake,
  dueWakes,
  failWake,
  getWake,
  latenessSeconds,
  listWakes,
  nextSlot,
  pendingWakes,
  recoverInterruptedWakes,
  rescheduleWake,
  type NewWake,
  type Wake,
  type WakeKind,
  type WakeStatus,
} from "./wakes";
