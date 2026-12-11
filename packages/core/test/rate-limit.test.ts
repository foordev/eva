import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema, type EvaConfig } from "@eva/config";
import { openDatabase } from "@eva/memory";
import type { PolicyContext } from "@eva/tools";
import { ask, type AgentEvent } from "../src/index";

/**
 * A provider that says no once, with a wait, and then answers. The wait is 50ms
 * so the test is fast; the shape is the one DeepSeek sends back.
 */
let hits = 0;
let limitFirst = true;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const body = (await request.json().catch(() => ({}))) as { model?: string };
    hits += 1;
    if (limitFirst && hits === 1) {
      return new Response(JSON.stringify({ error: { message: "Rate limit reached", type: "rate_limit" } }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "0.05" },
      });
    }
    const chunk = (delta: object, finish: string | null) =>
      `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 0, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    return new Response(
      new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode(chunk({ role: "assistant", content: "ok" }, null)));
          controller.enqueue(encoder.encode(chunk({}, "stop")));
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});
afterAll(() => server.stop(true));

const rolesFile = () => join(mkdtempSync(join(tmpdir(), "eva-rate-")), "roles.json");

function config(): EvaConfig {
  process.env.RATE_KEY = "test-key";
  return ConfigSchema.parse({
    roles: { chat: { model: "rate/model-a", fallback: [] }, worker: { model: "rate/model-a", fallback: [] } },
    overrides: { roles: rolesFile() },
    providers: {
      rate: {
        kind: "openai-compatible",
        apiKey: "env:RATE_KEY",
        baseURL: `http://127.0.0.1:${server.port}/v1`,
        models: ["model-a"],
      },
    },
  });
}

const policy: PolicyContext = {
  channel: "cli",
  workspaceRoot: "/tmp/eva-rate-ws",
  mediumAtKeyboard: "auto",
  shellAllowlist: [],
};

describe("a provider that asks for time", () => {
  test("the run waits the time it asked for and answers on the next attempt", async () => {
    hits = 0;
    limitFirst = true;
    const events: AgentEvent[] = [];
    const result = await ask(
      {
        config: config(),
        db: openDatabase(":memory:"),
        approve: async () => ({ approved: false, by: "test" }),
        policy,
        memory: false,
        onEvent: (event) => events.push(event),
      },
      "hello",
    );

    expect(result.text).toBe("ok");
    expect(hits).toBe(2);
    const waiting = events.filter((event) => event.type === "waiting");
    expect(waiting).toHaveLength(1);
    const first = waiting[0] as Extract<AgentEvent, { type: "waiting" }>;
    expect(first.askedMs).toBe(50);
    expect(first.waitMs).toBe(50);
    expect(first.attempt).toBe(1);
    expect(first.attempts).toBe(2);
  }, 10_000);

  test("a failure that time cannot fix is not waited on, and the message counts the attempts", async () => {
    hits = 0;
    limitFirst = false;
    const broken = config();
    broken.providers = {
      ...broken.providers,
      rate: { ...(broken.providers.rate as object), baseURL: "http://127.0.0.1:1/v1" } as never,
    };
    const events: AgentEvent[] = [];
    const started = Date.now();
    await expect(
      ask(
        {
          config: broken,
          db: openDatabase(":memory:"),
          approve: async () => ({ approved: false, by: "test" }),
          policy,
          memory: false,
          onEvent: (event) => events.push(event),
        },
        "hello",
      ),
    ).rejects.toThrow(/Cannot connect|ECONNREFUSED/);
    // No wait was taken: a refused connection is not a rate limit. And one
    // attempt is one attempt, so the message does not invent a count.
    expect(events.filter((event) => event.type === "waiting")).toHaveLength(0);
    expect(Date.now() - started).toBeLessThan(2_000);
  }, 10_000);
});
