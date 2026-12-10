import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema, type EvaConfig } from "@eva/config";
import {
  openDatabase,
  runWithChildren,
  startRun,
  createConversation,
  type EvaDatabase,
} from "@eva/memory";
import { ToolError, type PolicyContext } from "@eva/tools";
import { ask, createSpawnHandler, spawnSubAgent } from "../src/index";

const workspace = () => mkdtempSync(join(tmpdir(), "eva-ws-"));
const results = () => mkdtempSync(join(tmpdir(), "eva-results-"));

function configWith(subagents: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}): EvaConfig {
  return ConfigSchema.parse({
    roles: { chat: { model: "stub/echo" }, worker: { model: "stub/echo" } },
    subagents: { prices: { "stub/echo": { in: 0, out: 0 } }, ...subagents },
    ...overrides,
  });
}

const policyFor = (workspaceRoot: string): PolicyContext => ({
  channel: "cli",
  workspaceRoot,
  mediumAtKeyboard: "auto",
  shellAllowlist: ["git", "ls"],
});

const yes = async () => ({ approved: true, by: "test" });

const rows = (db: EvaDatabase, sql: string) => db.query(sql).all() as Array<Record<string, unknown>>;

describe("the sub-agent layer", () => {
  test("a spawn produces a child run with its own conversation and the worker role", async () => {
    const ws = workspace();
    const db = openDatabase(":memory:");
    const config = configWith();
    const spawn = createSpawnHandler({
      config,
      db,
      approve: yes,
      policy: policyFor(ws),
      resultDir: results(),
    });

    const parent = await ask({ config, db, approve: yes, policy: policyFor(ws), spawn }, "spawn job: list files");
    expect(parent.toolCalls[0]?.tool).toBe("agent.spawn");
    expect(parent.toolCalls[0]?.status).toBe("ok");

    const runs = rows(db, "SELECT id, role, parent_run_id, job_id, status FROM runs ORDER BY started_at");
    expect(runs).toHaveLength(2);
    const child = runs.find((row) => row.parent_run_id === parent.runId);
    expect(child).toBeDefined();
    expect(child?.role).toBe("worker");
    expect(child?.job_id).toBe(parent.runId);
    expect(child?.status).toBe("ok");

    // The child's answer reached the parent as a result, and the parent used it.
    const spawnRow = rows(db, "SELECT output_json FROM tool_calls WHERE tool = 'agent.spawn'")[0];
    const output = JSON.parse(String(spawnRow?.output_json)) as Record<string, unknown>;
    expect(output.runId).toBe(child?.id);
    expect(output.toolCalls).toBe(1);
    expect(String(output.summary).length).toBeGreaterThan(0);

    // The child's own tool call is a row on the child run, not on the parent.
    const childCalls = rows(db, `SELECT tool, status FROM tool_calls WHERE run_id = '${String(child?.id)}'`);
    expect(childCalls.map((row) => row.tool)).toContain("fs.list");
  });

  test("the child's prompt is the job, and none of the parent's messages", async () => {
    const ws = workspace();
    const db = openDatabase(":memory:");
    const config = configWith();
    const spawn = createSpawnHandler({ config, db, approve: yes, policy: policyFor(ws), resultDir: results() });

    await ask(
      { config, db, approve: yes, policy: policyFor(ws), spawn },
      "spawn job: list files",
    );

    const childConversation = rows(db, "SELECT id FROM conversations WHERE channel = 'subagent'");
    expect(childConversation).toHaveLength(1);
    const childMessages = rows(
      db,
      `SELECT role, content FROM messages WHERE conversation_id = '${String(childConversation[0]?.id)}' ORDER BY created_at`,
    );
    expect(childMessages[0]?.role).toBe("user");
    expect(childMessages[0]?.content).toBe("list files");
    expect(childMessages.some((message) => String(message.content).includes("spawn job:"))).toBe(false);
  });

  test("a card raised inside a child names the child run and the job, and a denial stops that call", async () => {
    const ws = workspace();
    const db = openDatabase(":memory:");
    const config = configWith();
    const cards: Array<{ childRunId?: string; job?: string; tool: string; tier: string }> = [];
    const denyAll = async (card: { childRunId?: string; job?: string; tool: string; tier: string }) => {
      cards.push(card);
      return { approved: false, by: "test" };
    };
    const spawn = createSpawnHandler({ config, db, approve: denyAll, policy: policyFor(ws), resultDir: results() });

    const parent = await ask({ config, db, approve: denyAll, policy: policyFor(ws), spawn }, "spawn job: write file");

    // The parent's own spawn call is medium, so it raises a card too; the one
    // that matters is the child's write, which asks because a child asks by default.
    const childCard = cards.find((card) => card.tool === "fs.write");
    expect(childCard).toBeDefined();
    expect(childCard?.childRunId).toBeTruthy();
    expect(childCard?.childRunId).not.toBe(parent.runId);
    expect(childCard?.job).toBe("write file");

    const child = rows(db, `SELECT id FROM runs WHERE parent_run_id = '${parent.runId}'`)[0];
    const childCalls = rows(db, `SELECT tool, status FROM tool_calls WHERE run_id = '${String(child?.id)}'`);
    expect(childCalls).toEqual([{ tool: "fs.write", status: "denied" }]);
    expect(existsSync(join(ws, "notes/stub.md"))).toBe(false);
  });

  test("at the last allowed depth the spawn tool is gone, and a forced call is refused", async () => {
    const config = configWith({ maxDepth: 1 });
    const db = openDatabase(":memory:");
    const deps = { config, db, approve: yes, policy: policyFor(workspace()), resultDir: results() };

    const forced = spawnSubAgent(deps, { job: "list files" }, {
      runId: "run_parent",
      jobId: "run_parent",
      depth: 1,
      lineage: [],
    });
    await expect(forced).rejects.toBeInstanceOf(ToolError);
    await expect(forced).rejects.toThrow(/subagent\.depth/);
  });

  test("three children running means a fourth spawn is refused with the cap named", async () => {
    const config = configWith({ maxConcurrent: 3 });
    const db = openDatabase(":memory:");
    const conversationId = createConversation(db, "cli", "root");
    const root = startRun(db, conversationId, { role: "chat" });
    for (let index = 0; index < 3; index += 1) {
      // Left running on purpose: this is what a busy machine looks like.
      startRun(db, createConversation(db, "subagent", `job ${index}`), {
        role: "worker",
        parentRunId: root,
        jobId: root,
      });
    }

    const spawn = createSpawnHandler({ config, db, approve: yes, policy: policyFor(workspace()), resultDir: results() });
    await expect(
      spawn({ job: "summarise the changelog" }, { runId: root, jobId: root, depth: 0, lineage: [] }),
    ).rejects.toThrow(/subagent\.concurrent/);
  });

  test("children per job are capped", async () => {
    const ws = workspace();
    const db = openDatabase(":memory:");
    const config = configWith({ maxPerJob: 1 });
    const spawn = createSpawnHandler({ config, db, approve: yes, policy: policyFor(ws), resultDir: results() });

    await ask({ config, db, approve: yes, policy: policyFor(ws), spawn }, "spawn job: list files");
    const second = await ask({ config, db, approve: yes, policy: policyFor(ws), spawn }, "spawn job: list files again");

    // The second turn is its own job, so the per-job cap does not fire; the
    // cycle check is what catches the repeat, and it is a different cap.
    expect(second.toolCalls[0]?.status).toBe("ok");

    const job = rows(db, "SELECT id FROM runs WHERE parent_run_id IS NULL ORDER BY started_at")[0];
    const spawnAgain = spawnSubAgent(
      { config, db, approve: yes, policy: policyFor(ws), resultDir: results() },
      { job: "one more job" },
      { runId: String(job?.id), jobId: String(job?.id), depth: 0, lineage: [] },
    );
    await expect(spawnAgain).rejects.toThrow(/subagent\.per-job/);
  });

  test("a child that spends past the ceiling is stopped and says so", async () => {
    const ws = workspace();
    const db = openDatabase(":memory:");
    // $100,000 per million tokens: one stub step is about two dollars.
    const config = configWith({ prices: { "stub/echo": { in: 100_000, out: 100_000 } } });
    const spawn = createSpawnHandler({ config, db, approve: yes, policy: policyFor(ws), resultDir: results() });

    await ask({ config, db, approve: yes, policy: policyFor(ws), spawn }, "spawn job: list files");

    const child = rows(db, "SELECT id, stopped_by, steps, status FROM runs WHERE parent_run_id IS NOT NULL")[0];
    expect(child?.stopped_by).toBe("budget");
    expect(child?.status).toBe("ok");
    expect(Number(child?.steps)).toBe(1);

    const output = JSON.parse(
      String(rows(db, "SELECT output_json FROM tool_calls WHERE tool = 'agent.spawn'")[0]?.output_json),
    ) as Record<string, unknown>;
    expect(output.stoppedBy).toBe("budget");
    expect(Number(output.costUsd)).toBeGreaterThan(0.5);
  });

  test("a result over the cap becomes a file and the summary carries the path", async () => {
    const ws = workspace();
    const db = openDatabase(":memory:");
    const config = configWith({ maxResultChars: 500 });
    const resultDir = results();
    const spawn = createSpawnHandler({ config, db, approve: yes, policy: policyFor(ws), resultDir });

    const long = "x".repeat(40_000);
    await ask({ config, db, approve: yes, policy: policyFor(ws), spawn }, `spawn job: echo ${long}`);

    const output = JSON.parse(
      String(rows(db, "SELECT output_json FROM tool_calls WHERE tool = 'agent.spawn'")[0]?.output_json),
    ) as { summary: string; files: string[] };

    expect(output.files).toHaveLength(1);
    const path = output.files[0] as string;
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).toHaveLength(40_000);
    expect(output.summary.length).toBeLessThan(1_000);
    expect(output.summary).toContain(path);
  });

  test("a role a child may not run on is refused", async () => {
    const config = configWith();
    const db = openDatabase(":memory:");
    const deps = { config, db, approve: yes, policy: policyFor(workspace()), resultDir: results() };
    await expect(
      spawnSubAgent(deps, { job: "think hard", role: "chat" }, {
        runId: "run_x",
        jobId: "run_x",
        depth: 0,
        lineage: [],
      }),
    ).rejects.toThrow(/subagent\.role/);
  });

  test("the same job twice in one lineage is a cycle", async () => {
    const ws = workspace();
    const db = openDatabase(":memory:");
    const config = configWith({ maxPerJob: 5 });
    const deps = { config, db, approve: yes, policy: policyFor(ws), resultDir: results() };

    const first = await spawnSubAgent(deps, { job: "list files" }, {
      runId: "run_job",
      jobId: "run_job",
      depth: 0,
      lineage: [],
    });
    expect(first.stoppedBy).toBe("model");

    await expect(
      spawnSubAgent(deps, { job: "  LIST FILES " }, { runId: "run_job", jobId: "run_job", depth: 0, lineage: [] }),
    ).rejects.toThrow(/subagent\.cycle/);
  });

  test("eva runs can show a parent and its child with role and model", async () => {
    const ws = workspace();
    const db = openDatabase(":memory:");
    const config = configWith();
    const spawn = createSpawnHandler({ config, db, approve: yes, policy: policyFor(ws), resultDir: results() });

    const parent = await ask({ config, db, approve: yes, policy: policyFor(ws), spawn }, "spawn job: list files");
    const tree = runWithChildren(db, parent.runId);

    expect(tree).toHaveLength(2);
    expect(tree[0]?.role).toBe("chat");
    expect(tree[1]?.role).toBe("worker");
    expect(tree[1]?.model).toBe("stub/echo");
    expect(tree[1]?.parent_run_id).toBe(parent.runId);
  });

  test("a large child result does not grow the parent's context by the raw size", async () => {
    const ws = workspace();
    const db = openDatabase(":memory:");
    const config = configWith({ maxResultChars: 300 });
    const spawn = createSpawnHandler({ config, db, approve: yes, policy: policyFor(ws), resultDir: results() });

    // A parent that asks for a big job: what it sees is the capped summary.
    const long = "y".repeat(20_000);
    await ask({ config, db, approve: yes, policy: policyFor(ws), spawn }, `spawn job: echo ${long}`);
    const output = String(rows(db, "SELECT output_json FROM tool_calls WHERE tool = 'agent.spawn'")[0]?.output_json);
    expect(output.length).toBeLessThan(1_500);
  });

  test("a child cannot promote itself by asking for another role's tools", async () => {
    const ws = workspace();
    const db = openDatabase(":memory:");
    const config = configWith();
    const spawn = createSpawnHandler({ config, db, approve: yes, policy: policyFor(ws), resultDir: results() });

    await expect(
      spawn({ job: "read the notes", tools: ["fs.read", "made.up.tool"] }, {
        runId: "run_z",
        jobId: "run_z",
        depth: 0,
        lineage: [],
      }),
    ).rejects.toThrow(/subagent\.tools/);
  });
});
