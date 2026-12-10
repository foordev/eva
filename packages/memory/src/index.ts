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

export function startRun(
  db: EvaDatabase,
  conversationId: string,
  options: { role?: string; parentRunId?: string } = {},
): string {
  const runId = id("run");
  db.query(
    "INSERT INTO runs (id, conversation_id, started_at, status, role, parent_run_id) VALUES (?, ?, ?, 'running', ?, ?)",
  ).run(runId, conversationId, now(), options.role ?? null, options.parentRunId ?? null);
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
  },
): void {
  db.query(
    `UPDATE runs SET ended_at = ?, status = ?, model = COALESCE(?, model), role = COALESCE(?, role),
       steps = COALESCE(?, steps), tokens_in = COALESCE(?, tokens_in), tokens_out = COALESCE(?, tokens_out),
       error = ?, stopped_by = COALESCE(?, stopped_by)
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
      `SELECT id, status, role, model, steps, parent_run_id, stopped_by, started_at, ended_at
       FROM runs ORDER BY started_at DESC LIMIT ?`,
    )
    .all(limit) as Array<{
    id: string;
    status: string;
    role: string | null;
    model: string | null;
    steps: number;
    parent_run_id: string | null;
    stopped_by: string | null;
    started_at: string;
    ended_at: string | null;
  }>;
}
