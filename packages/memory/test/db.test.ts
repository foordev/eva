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
