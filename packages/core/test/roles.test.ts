import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema, runtimeConfig, writeRoleOverride, type EvaConfig } from "@eva/config";
import { openDatabase } from "@eva/memory";
import type { PolicyContext } from "@eva/tools";
import { ask } from "../src/index";

/** Records the model each request asks for, and answers like a chat endpoint. */
const asked: string[] = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const body = (await request.json().catch(() => ({}))) as { model?: string };
    asked.push(String(body.model));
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

const rolesFile = () => join(mkdtempSync(join(tmpdir(), "eva-run-roles-")), "roles.json");

function config(): EvaConfig {
  process.env.ECHO_KEY = "test-key";
  return ConfigSchema.parse({
    roles: { chat: { model: "echo/model-a", fallback: [] }, worker: { model: "echo/model-a", fallback: [] } },
    overrides: { roles: rolesFile() },
    providers: {
      echo: {
        kind: "openai-compatible",
        apiKey: "env:ECHO_KEY",
        baseURL: `http://127.0.0.1:${server.port}/v1`,
        models: ["model-a", "model-b"],
      },
    },
  });
}

const policy: PolicyContext = {
  channel: "cli",
  workspaceRoot: "/tmp/eva-roles-ws",
  mediumAtKeyboard: "auto",
  shellAllowlist: [],
};

const run = async (config: EvaConfig, text: string) =>
  ask(
    {
      config,
      db: openDatabase(":memory:"),
      approve: async () => ({ approved: false, by: "test" }),
      policy,
      memory: false,
    },
    text,
  );

describe("a role chosen at the dashboard, read per run", () => {
  test("the config default answers first, and the override answers on the next run without a restart", async () => {
    const base = config();
    asked.length = 0;

    await run(base, "first");
    expect(asked).toEqual(["model-a"]);

    // The same config object, the same process: only the override file changed.
    writeRoleOverride(base.overrides.roles, { chat: "echo/model-b", updatedAt: new Date().toISOString() });
    await run(base, "second");
    expect(asked).toEqual(["model-a", "model-b"]);

    // And the file is what made the difference, so removing it goes back.
    writeRoleOverride(base.overrides.roles, {});
    await run(base, "third");
    expect(asked).toEqual(["model-a", "model-b", "model-a"]);
  });

  test("an override the provider does not declare is ignored, and the run still answers on the default", async () => {
    const base = config();
    asked.length = 0;
    writeRoleOverride(base.overrides.roles, { chat: "echo/model-z" });

    await run(base, "hello");
    expect(asked).toEqual(["model-a"]);
    expect(runtimeConfig(base).error).toContain("does not declare");
  });
});
