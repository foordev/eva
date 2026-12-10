import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema, type EvaConfig } from "@eva/config";
import {
  countMessages,
  createConversation,
  createWake,
  getConversationSummary,
  getWake,
  openDatabase,
  recordMessage,
  rememberFact,
  setConversationSummary,
  type EvaDatabase,
} from "@eva/memory";
import {
  assembleContext,
  fireDueWakes,
  maybeSummarise,
  memoryHandlers,
  wakePrompt,
} from "../src/index";
import { countFacts, listFacts, pendingWakes, searchFacts } from "@eva/memory";

function configWith(overrides: Record<string, unknown> = {}): EvaConfig {
  return ConfigSchema.parse({
    roles: { chat: { model: "stub/echo" } },
    ...overrides,
  });
}

function seed(db: EvaDatabase, conversationId: string, turns: number): void {
  for (let index = 0; index < turns; index += 1) {
    recordMessage(db, { conversationId, role: "user", content: `question ${index}` });
    recordMessage(db, { conversationId, role: "assistant", content: `answer ${index}` });
  }
}

describe("the prompt assembler", () => {
  test("a fresh conversation is just the prompt", () => {
    const db = openDatabase(":memory:");
    const config = configWith();
    const conversationId = createConversation(db, "cli");
    const context = assembleContext(db, config, { conversationId, prompt: "hello" });
    expect(context.messages).toEqual([{ role: "user", content: "hello" }]);
    expect(context.memoryBlock).toBe("");
  });

  test("the recent window is bounded, and the turn being asked is last", () => {
    const db = openDatabase(":memory:");
    const config = configWith({ memory: { recentMessages: 4 } });
    const conversationId = createConversation(db, "cli");
    seed(db, conversationId, 20);
    // ask() records the turn before it assembles, so the prompt is already a row.
    recordMessage(db, { conversationId, role: "user", content: "and now?" });
    const context = assembleContext(db, config, { conversationId, prompt: "and now?" });
    expect(context.messages).toHaveLength(4);
    expect(context.messages.at(-1)).toEqual({ role: "user", content: "and now?" });
    // The oldest turns are gone, the newest are not.
    expect(context.messages.map((message) => message.content)).not.toContain("answer 0");
    expect(context.messages.map((message) => message.content)).toContain("answer 19");
  });

  test("facts that match the message go into the system prompt, and unrelated ones do not", () => {
    const db = openDatabase(":memory:");
    const config = configWith();
    rememberFact(db, { kind: "preference", text: "Prefers short answers with no filler." });
    rememberFact(db, { kind: "about", text: "Keeps a bicycle in the hall." });
    const conversationId = createConversation(db, "cli");
    const context = assembleContext(db, config, { conversationId, prompt: "how long should your answers be" });
    expect(context.memoryBlock).toContain("short answers");
    expect(context.stats.facts).toBeGreaterThan(0);
    expect(context.memoryBlock.startsWith("What you remember about him")).toBe(true);
  });

  test("the summary stands in for the turns that were dropped", () => {
    const db = openDatabase(":memory:");
    const config = configWith({ memory: { recentMessages: 2 } });
    const conversationId = createConversation(db, "cli");
    seed(db, conversationId, 5);
    setConversationSummary(db, conversationId, "He asked about the build and chose Bun.", 6);
    const context = assembleContext(db, config, { conversationId, prompt: "carry on" });
    expect(context.memoryBlock).toContain("Earlier in this conversation");
    expect(context.memoryBlock).toContain("chose Bun");
    expect(context.stats.summaryChars).toBeGreaterThan(0);
  });

  test("the character ceiling drops the oldest turns rather than growing the prompt", () => {
    const db = openDatabase(":memory:");
    const config = configWith({ memory: { recentMessages: 50, contextChars: 300 } });
    const conversationId = createConversation(db, "cli");
    for (let index = 0; index < 20; index += 1) {
      recordMessage(db, { conversationId, role: "user", content: `x`.repeat(100) + ` ${index}` });
    }
    const context = assembleContext(db, config, { conversationId, prompt: "last" });
    expect(context.stats.chars).toBeLessThanOrEqual(300);
    expect(context.messages.at(-1)?.content).toBe("last");
    expect(context.messages.length).toBeLessThan(20);
  });
});

describe("the rolling summary", () => {
  test("nothing is summarised below the threshold", async () => {
    const db = openDatabase(":memory:");
    const config = configWith({ memory: { summariseAfter: 40 } });
    const conversationId = createConversation(db, "cli");
    seed(db, conversationId, 5);
    const result = await maybeSummarise({ db, config, conversationId });
    expect(result.summarised).toBe(false);
    expect(getConversationSummary(db, conversationId).summary).toBe("");
  });

  test("past the threshold, everything but the recent window is folded in and the marker moves", async () => {
    const db = openDatabase(":memory:");
    const config = configWith({ memory: { summariseAfter: 6, recentMessages: 4 } });
    const conversationId = createConversation(db, "cli");
    seed(db, conversationId, 10);
    const result = await maybeSummarise({ db, config, conversationId });
    expect(result.summarised).toBe(true);
    const summary = getConversationSummary(db, conversationId);
    expect(summary.summary.length).toBeGreaterThan(0);
    expect(summary.upto).toBe(countMessages(db, conversationId) - 4);
  });

  test("the next turn sees the summary in place of the turns it replaced", async () => {
    const db = openDatabase(":memory:");
    const config = configWith({ memory: { summariseAfter: 4, recentMessages: 2 } });
    const conversationId = createConversation(db, "cli");
    seed(db, conversationId, 6);
    await maybeSummarise({ db, config, conversationId });
    const context = assembleContext(db, config, { conversationId, prompt: "next" });
    expect(context.memoryBlock).toContain("Earlier in this conversation");
    expect(context.messages.length).toBeLessThanOrEqual(3);
  });
});

describe("the scheduler", () => {
  test("a due wake fires once, through the runner, and is marked fired", async () => {
    const db = openDatabase(":memory:");
    const config = configWith();
    const wake = createWake(db, { kind: "at", prompt: "check the build", dueAt: "2026-12-11T09:00:00.000Z" });
    const seen: string[] = [];
    const run = async (fired: { id: string }) => {
      seen.push(fired.id);
      return { runId: "run_x" };
    };
    const first = await fireDueWakes(db, run, { now: new Date("2026-12-11T09:00:10.000Z") });
    expect(first).toHaveLength(1);
    expect(seen).toEqual([wake.id]);
    expect(getWake(db, wake.id)?.status).toBe("fired");
    expect(getWake(db, wake.id)?.late_by_seconds).toBe(10);
    // A second tick with the same clock finds nothing: it was taken.
    expect(await fireDueWakes(db, run, { now: new Date("2026-12-11T09:00:20.000Z") })).toHaveLength(0);
  });

  test("a cadence wake goes back to pending on its next slot", async () => {
    const db = openDatabase(":memory:");
    const wake = createWake(db, {
      kind: "every",
      prompt: "check the build",
      intervalMinutes: 60,
      dueAt: "2026-12-11T09:00:00.000Z",
    });
    await fireDueWakes(db, async () => ({ runId: "run_y" }), { now: new Date("2026-12-11T09:00:05.000Z") });
    const after = getWake(db, wake.id);
    expect(after?.status).toBe("pending");
    expect(after?.next_due_at).toBe("2026-12-11T10:00:00.000Z");
  });

  test("a wake that fails says so instead of vanishing", async () => {
    const db = openDatabase(":memory:");
    const wake = createWake(db, { kind: "at", prompt: "check", dueAt: "2026-12-11T09:00:00.000Z" });
    const outcomes = await fireDueWakes(
      db,
      async () => {
        throw new Error("provider refused the key");
      },
      { now: new Date("2026-12-11T09:00:00.000Z") },
    );
    expect(outcomes[0]?.error).toContain("provider refused");
    expect(getWake(db, wake.id)?.status).toBe("failed");
    expect(getWake(db, wake.id)?.note).toContain("provider refused");
  });

  test("a late wake is told it is late, and an on-time one is not", () => {
    const config = configWith({ wakes: { lateGraceSeconds: 60 } });
    const wake = {
      id: "wake_1",
      kind: "at" as const,
      prompt: "check the build",
      due_at: "2026-12-11T09:00:00.000Z",
      interval_minutes: null,
      condition: null,
      conversation_id: null,
      channel: "cli",
      status: "pending" as const,
      created_at: "2026-12-11T08:00:00.000Z",
      fired_at: null,
      next_due_at: "2026-12-11T09:00:00.000Z",
      run_id: null,
      late_by_seconds: null,
      note: null,
    };
    expect(wakePrompt(wake, 5, config)).toBe("check the build");
    expect(wakePrompt(wake, 3_600, config)).toContain("due 60 minutes ago");
  });
});

describe("the memory and wake tools, as the model reaches them", () => {
  const setup = (overrides: Record<string, unknown> = {}) => {
    const db = openDatabase(":memory:");
    const config = configWith({ memory: { knowledgeDir: mkdtempSync(join(tmpdir(), "eva-k-")) }, ...overrides });
    const conversationId = createConversation(db, "cli");
    const handlers = memoryHandlers({ db, config, conversationId });
    return { db, config, conversationId, handlers };
  };

  test("remembering the same thing twice keeps one fact", async () => {
    const { db, handlers } = setup();
    const first = (await handlers["memory.remember"]!({ text: "prefers short answers", kind: "preference" })) as {
      action: string;
      id: string;
    };
    const second = (await handlers["memory.remember"]!({ text: "prefers short answers", kind: "preference" })) as {
      action: string;
      id: string;
    };
    expect(first.action).toBe("kept");
    expect(second.action).toBe("already known");
    expect(second.id).toBe(first.id);
    expect(countFacts(db)).toBe(1);
  });

  test("a rewrite names the old text so the correction is visible", async () => {
    const { db, handlers } = setup();
    const { id } = (await handlers["memory.remember"]!({ text: "prefers long answers" })) as { id: string };
    const result = (await handlers["memory.remember"]!({ id, text: "prefers short answers" })) as {
      action: string;
      was: string;
      now: string;
    };
    expect(result.action).toBe("rewritten");
    expect(result.was).toBe("prefers long answers");
    expect(result.now).toBe("prefers short answers");
    expect(searchFacts(db, "short answers")).toHaveLength(1);
  });

  test("a wake is scheduled, listed and cancelled", async () => {
    const { handlers, conversationId } = setup();
    const created = (await handlers["wake.create"]!({
      prompt: "check the build",
      at: "2026-12-11T09:00:00.000Z",
    })) as { id: string; dueAt: string };
    expect(created.dueAt).toBe("2026-12-11T09:00:00.000Z");
    const listed = (await handlers["wake.list"]!({})) as { wakes: Array<{ id: string }> };
    expect(listed.wakes.map((wake) => wake.id)).toEqual([created.id]);
    const cancelled = (await handlers["wake.cancel"]!({ id: created.id })) as { cancelled: boolean };
    expect(cancelled.cancelled).toBe(true);
    expect(conversationId).toBeDefined();
  });

  test("a wake that would duplicate one already pending is not scheduled twice", async () => {
    const { db, handlers } = setup();
    const first = (await handlers["wake.create"]!({ prompt: "check the build", everyMinutes: 60 })) as { id: string };
    const again = (await handlers["wake.create"]!({ prompt: "check the build", everyMinutes: 60 })) as {
      id: string;
      note?: string;
    };
    expect(again.id).toBe(first.id);
    expect(again.note).toContain("already pending");
    expect(pendingWakes(db)).toHaveLength(1);
  });

  test("wakes stop at the configured ceiling instead of piling up", async () => {
    const { db, handlers } = setup({ wakes: { maxPending: 2 } });
    await handlers["wake.create"]!({ prompt: "one", everyMinutes: 60 });
    await handlers["wake.create"]!({ prompt: "two", everyMinutes: 60 });
    await expect(handlers["wake.create"]!({ prompt: "three", everyMinutes: 60 })).rejects.toThrow(
      "which is the limit",
    );
    expect(pendingWakes(db)).toHaveLength(2);
  });

  test("forgetting by phrase reports what it removed", async () => {
    const { db, handlers } = setup();
    await handlers["memory.remember"]!({ text: "hates being asked for screenshots" });
    await handlers["memory.remember"]!({ text: "lives in Casablanca" });
    const result = (await handlers["memory.forget"]!({ match: "screenshots" })) as { removed: number };
    expect(result.removed).toBe(1);
    expect(listFacts(db)).toHaveLength(1);
  });
});
