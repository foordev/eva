import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createConversation,
  finishRun,
  openDatabase,
  recordApproval,
  recordMessage,
  recordToolCall,
  recoverInterruptedRuns,
  runsSummary,
  startRun,
  toolCallsForRun,
} from "../src/index";

const tempDb = () => join(mkdtempSync(join(tmpdir(), "eva-db-")), "eva.db");

describe("the database", () => {
  test("opens a file, creates the schema and survives a reopen", () => {
    const path = tempDb();
    const db = openDatabase(path);
    const conversationId = createConversation(db, "cli", "first");
    recordMessage(db, { conversationId, role: "user", content: "hello" });
    db.close();

    const again = openDatabase(path);
    const rows = again.query("SELECT role, content FROM messages").all() as Array<{ role: string; content: string }>;
    expect(rows).toEqual([{ role: "user", content: "hello" }]);
  });

  test("a run, its tool calls and the approval that allowed one", () => {
    const db = openDatabase(":memory:");
    const conversationId = createConversation(db, "cli");
    const runId = startRun(db, conversationId);
    const callId = recordToolCall(db, {
      runId,
      tool: "shell.exec",
      input: { argv: ["ffmpeg"] },
      output: { code: 0 },
      status: "ok",
      durationMs: 12,
      approvedBy: "cli:keyboard",
      tier: "high",
      reason: "Runs ffmpeg, which is not on the allowlist.",
    });
    recordApproval(db, { toolCallId: callId, decision: "approved", by: "cli:keyboard", channel: "cli" });
    finishRun(db, runId, { status: "ok", model: "stub/echo", steps: 2, tokensIn: 10, tokensOut: 20 });

    const calls = toolCallsForRun(db, runId);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.tool).toBe("shell.exec");
    expect(calls[0]?.tier).toBe("high");
    expect(calls[0]?.approved_by).toBe("cli:keyboard");

    const approvals = db.query("SELECT decision, by FROM approvals").all();
    expect(approvals).toEqual([{ decision: "approved", by: "cli:keyboard" }]);

    const runs = runsSummary(db);
    expect(runs[0]?.status).toBe("ok");
    expect(runs[0]?.steps).toBe(2);
  });

  test("a run that failed keeps its error, so the audit log can explain it", () => {
    const db = openDatabase(":memory:");
    const conversationId = createConversation(db, "cli");
    const runId = startRun(db, conversationId);
    finishRun(db, runId, { status: "error", error: "provider 500" });
    const row = db.query("SELECT status, error FROM runs WHERE id = ?").get(runId) as {
      status: string;
      error: string;
    };
    expect(row.status).toBe("error");
    expect(row.error).toBe("provider 500");
  });
});

describe("the audit trail names the role and the chain", () => {
  test("a run records its role, its parent and the reason it stopped", () => {
    const db = openDatabase(":memory:");
    const conversationId = createConversation(db, "cli");
    const parent = startRun(db, conversationId, { role: "chat" });
    const child = startRun(db, conversationId, { role: "worker", parentRunId: parent });
    finishRun(db, child, {
      status: "error",
      model: "deepseek/deepseek-flash",
      role: "worker",
      tokensIn: 120,
      tokensOut: 40,
      stoppedBy: "budget",
    });

    const rows = runsSummary(db);
    const row = rows.find((candidate) => candidate.id === child);
    expect(row?.role).toBe("worker");
    expect(row?.parent_run_id).toBe(parent);
    expect(row?.stopped_by).toBe("budget");
    expect(row?.model).toBe("deepseek/deepseek-flash");
  });

  test("the added columns land on a database that already existed", () => {
    const dir = mkdtempSync(join(tmpdir(), "eva-db-"));
    const path = join(dir, "eva.db");
    const first = openDatabase(path);
    const conversationId = createConversation(first, "cli");
    startRun(first, conversationId, { role: "chat" });
    first.close();

    // Opening it again must not try to add the same columns twice.
    const second = openDatabase(path);
    const conversationId2 = createConversation(second, "cli");
    const runId = startRun(second, conversationId2, { role: "worker", parentRunId: "run_parent" });
    const row = second.query("SELECT role, parent_run_id FROM runs WHERE id = ?").get(runId) as {
      role: string;
      parent_run_id: string;
    };
    expect(row.role).toBe("worker");
    expect(row.parent_run_id).toBe("run_parent");
    second.close();
  });

  test("a run left open by a dead process is closed at the next start", () => {
    const db = openDatabase(":memory:");
    const conversationId = createConversation(db, "cli");
    const open = startRun(db, conversationId, { role: "chat" });
    const done = startRun(db, conversationId, { role: "chat" });
    finishRun(db, done, { status: "ok", model: "stub/echo" });

    expect(recoverInterruptedRuns(db)).toBe(1);

    const rows = db.query("SELECT id, status, stopped_by, error FROM runs").all() as Array<{
      id: string;
      status: string;
      stopped_by: string | null;
      error: string | null;
    }>;
    const recovered = rows.find((row) => row.id === open);
    expect(recovered?.status).toBe("error");
    expect(recovered?.stopped_by).toBe("interrupted");
    expect(recovered?.error).toContain("interrupted");
    // The run that finished normally is untouched, and a second sweep is a no-op.
    expect(rows.find((row) => row.id === done)?.status).toBe("ok");
    expect(recoverInterruptedRuns(db)).toBe(0);
  });
});
