/**
 * The custom provider path, end to end: a provider that is not a built-in name,
 * registered in config as an openai-compatible block, pointed at a local server.
 * This is the same code path Ollama, LM Studio, vLLM, DeepSeek, Together and any
 * gateway take, so a passing test here is the long tail working.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema, egressHosts } from "@eva/config";
import { openDatabase } from "@eva/memory";
import type { PolicyContext } from "@eva/tools";
import { ask } from "../src/index";

const KEY = "sk-test-abcdef123456";
process.env.EVA_TEST_LOCAL_KEY = KEY;

type Captured = { path: string; auth: string | null; body: { model?: string } };

const requests: Captured[] = [];

function chunk(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function sse(answer: string): string {
  const base = { id: "chatcmpl-stub", object: "chat.completion.chunk", created: 0, model: "local-model" };
  return (
    chunk({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: answer }, finish_reason: null }] }) +
    chunk({
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 7, completion_tokens: 4, total_tokens: 11 },
    }) +
    "data: [DONE]\n\n"
  );
}

let answer = "hello from the stub";
let failWith: string | null = null;

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const body = (await request.json()) as { model?: string };
    requests.push({
      path: new URL(request.url).pathname,
      auth: request.headers.get("authorization"),
      body,
    });
    if (failWith) {
      return new Response(JSON.stringify({ error: { message: failWith } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(sse(answer), { headers: { "content-type": "text/event-stream" } });
  },
});

afterAll(() => {
  server.stop(true);
});

const baseURL = () => `http://127.0.0.1:${server.port}/v1`;

function configWith(chain: string[], modelId?: string) {
  return ConfigSchema.parse({
    roles: { chat: { model: chain[0], fallback: chain.slice(1) } },
    providers: {
      local: {
        kind: "openai-compatible",
        baseURL: baseURL(),
        apiKey: "env:EVA_TEST_LOCAL_KEY",
        ...(modelId ? { modelId } : {}),
      },
    },
  });
}

const policy = (): PolicyContext => ({
  channel: "cli",
  workspaceRoot: mkdtempSync(join(tmpdir(), "eva-ws-")),
  mediumAtKeyboard: "auto",
  shellAllowlist: ["ls"],
});

const yes = async () => ({ approved: true, by: "test" });

describe("a custom provider", () => {
  test("answers through the registry, with the key from the environment", async () => {
    requests.length = 0;
    failWith = null;
    answer = "hello from the stub";
    const db = openDatabase(":memory:");

    // The role names the provider alone: providers.local.modelId supplies the id.
    const result = await ask(
      { config: configWith(["local"], "local-model"), db, approve: yes, policy: policy() },
      "say hello",
    );

    expect(result.model).toBe("local");
    expect(result.text).toContain("hello from the stub");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.path).toBe("/v1/chat/completions");
    expect(requests[0]?.auth).toBe(`Bearer ${KEY}`);
    expect(requests[0]?.body.model).toBe("local-model");

    const run = db
      .query("SELECT status, model, tokens_in, tokens_out FROM runs ORDER BY started_at DESC LIMIT 1")
      .get() as { status: string; model: string; tokens_in: number; tokens_out: number };
    expect(run.status).toBe("ok");
    expect(run.model).toBe("local");
    expect(run.tokens_in).toBe(7);
    expect(run.tokens_out).toBe(4);
  });

  test("a provider that echoes the key in an error does not put it in the record", async () => {
    requests.length = 0;
    failWith = `Incorrect API key provided: ${KEY}. Check your key.`;
    const db = openDatabase(":memory:");

    let thrown = "";
    try {
      await ask(
        { config: configWith(["local"], "local-model"), db, approve: yes, policy: policy() },
        "say hello",
      );
    } catch (error) {
      thrown = (error as Error).message;
    }

    expect(thrown).not.toContain(KEY);
    expect(thrown).toContain("[redacted:EVA_TEST_LOCAL_KEY]");

    const run = db
      .query("SELECT status, error FROM runs ORDER BY started_at DESC LIMIT 1")
      .get() as { status: string; error: string | null };
    expect(run.status).toBe("error");
    expect(run.error ?? "").not.toContain(KEY);
    expect(run.error ?? "").toContain("[redacted:EVA_TEST_LOCAL_KEY]");
    failWith = null;
  });

  test("the custom host is the only model host in the egress allowlist", () => {
    const hosts = egressHosts(configWith(["local"], "local-model"));
    expect(hosts).toEqual([`127.0.0.1:${server.port}`]);

    const stubOnly = egressHosts(ConfigSchema.parse({ roles: { chat: { model: "stub/echo" } } }));
    expect(stubOnly).toEqual([]);
  });
});
