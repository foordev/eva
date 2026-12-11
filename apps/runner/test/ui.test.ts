/**
 * The dashboard, tested against a real bound server: the request contract, the
 * write path, and the one thing that must never happen, a value coming back.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema } from "@eva/config";
import { FileSecretStore } from "@eva/secrets";
import { poolFor, resetPools } from "@eva/core";
import { startUi } from "../src/ui";
import { mergeProviders } from "../src/providers";

const config = (overrides: Record<string, unknown> = {}) =>
  ConfigSchema.parse({
    roles: { chat: { model: "stub/echo" }, worker: { model: "stub/echo" } },
    overrides: { roles: `${mkdtempSync(join(tmpdir(), "eva-roles-"))}/roles.json` },
    ...overrides,
  });

function ui() {
  const store = new FileSecretStore(mkdtempSync(join(tmpdir(), "eva-ui-")));
  const writes: Array<{ name: string; action: string; surface: string }> = [];
  const handle = startUi({
    store,
    config: config(),
    expected: ["OPENAI_API_KEY"],
    port: 0,
    onWrite: (change) => writes.push(change),
  });
  return { store, handle, writes };
}

const jsonHeaders = (token: string, origin: string) => ({
  "content-type": "application/json",
  origin,
  "x-eva-session": token,
});

describe("the dashboard", () => {
  test("lists names and whether they are set, and never a value", async () => {
    const { store, handle } = ui();
    const base = handle.url.replace(/#.*$/, "");
    store.set("OPENAI_API_KEY", "sk-test-do-not-leak");
    const response = await fetch(`${base}api/secrets`, {
      headers: { "x-eva-session": handle.token },
    });
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).not.toContain("sk-test-do-not-leak");
    const body = JSON.parse(text) as { secrets: Array<{ name: string; set: boolean }> };
    expect(body.secrets).toEqual([{ name: "OPENAI_API_KEY", set: true }]);
    handle.stop();
  });

  test("a write with the session and origin lands in the store and the log", async () => {
    const { store, handle, writes } = ui();
    const base = handle.url.replace(/#.*$/, "");
    const origin = `http://127.0.0.1:${handle.port}`;
    const response = await fetch(`${base}api/secrets`, {
      method: "POST",
      headers: jsonHeaders(handle.token, origin),
      body: JSON.stringify({ name: "DEEPSEEK_API_KEY", value: "sk-deepseek-value" }),
    });
    expect(response.status).toBe(200);
    expect(store.get("DEEPSEEK_API_KEY")).toBe("sk-deepseek-value");
    expect(writes).toEqual([{ name: "DEEPSEEK_API_KEY", action: "set", surface: "ui" }]);
    const body = (await response.json()) as Record<string, unknown>;
    expect(JSON.stringify(body)).not.toContain("sk-deepseek-value");
    handle.stop();
  });

  test("a write from anywhere else is refused and writes nothing", async () => {
    const { store, handle } = ui();
    const url = `${handle.url.replace(/#.*$/, "")}api/secrets`;
    const origin = `http://127.0.0.1:${handle.port}`;
    const body = JSON.stringify({ name: "OPENAI_API_KEY", value: "should-not-land" });

    const noOrigin = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-eva-session": handle.token },
      body,
    });
    expect(noOrigin.status).toBe(403);

    const foreignOrigin = await fetch(url, {
      method: "POST",
      headers: jsonHeaders(handle.token, "http://evil.example"),
      body,
    });
    expect(foreignOrigin.status).toBe(403);

    const noToken = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body,
    });
    expect(noToken.status).toBe(403);

    const plainText = await fetch(url, {
      method: "POST",
      headers: { "content-type": "text/plain", origin, "x-eva-session": handle.token },
      body,
    });
    expect(plainText.status).toBe(403);

    expect(store.has("OPENAI_API_KEY")).toBe(false);
    handle.stop();
  });

  test("the page carries a content security policy and no inline script", async () => {
    const { handle } = ui();
    const response = await fetch(handle.url.replace(/#.*$/, ""));
    const html = await response.text();
    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(html).not.toContain("<script>");
    expect(html).toContain('src="/app.js"');
    handle.stop();
  });
});

describe("the model switcher", () => {
  test("lists the providers and refuses a model the provider does not declare", async () => {
    const rolesPath = `${mkdtempSync(join(tmpdir(), "eva-ui-roles-"))}/roles.json`;
    const store = new FileSecretStore(mkdtempSync(join(tmpdir(), "eva-ui-")));
    store.set("EMPERO_API_KEY", "sk-test-value");
    const changes: Array<{ role: string; model: string }> = [];
    const handle = startUi({
      store,
      config: config({
        overrides: { roles: rolesPath },
        // A paid model with no price is refused by the switcher, so this one is
        // priced the way a real provider would be.
        subagents: { prices: { "empero/empero/otter-alpha": { in: 1, out: 2 } } },
        providers: {
          empero: {
            kind: "openai-compatible",
            apiKey: "env:EMPERO_API_KEY",
            baseURL: "https://api.empero.org/v1",
            modelId: "empero/otter-alpha",
            models: ["empero/otter-alpha"],
          },
        },
      }),
      port: 0,
      onRoleChange: (change) => changes.push({ role: change.role, model: change.model }),
    });
    const origin = `http://127.0.0.1:${handle.port}`;
    const list = await fetch(`${origin}/api/roles`, { headers: { "x-eva-session": handle.token } });
    const data = (await list.json()) as {
      providers: Array<{ name: string; kind: string; models: string[]; keySet: boolean }>;
      active: Record<string, string | null>;
    };
    expect(data.providers.find((p) => p.name === "empero")).toMatchObject({
      name: "empero",
      kind: "openai-compatible",
      models: ["empero/otter-alpha"],
      keySet: true,
    });

    // A model that was never declared is refused with the list, and nothing is written.
    const refused = await fetch(`${origin}/api/roles`, {
      method: "POST",
      headers: jsonHeaders(handle.token, origin),
      body: JSON.stringify({ role: "chat", provider: "empero", model: "gpt-9" }),
    });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain("does not declare");

    // A declared one is applied and reported.
    const applied = await fetch(`${origin}/api/roles`, {
      method: "POST",
      headers: jsonHeaders(handle.token, origin),
      body: JSON.stringify({ role: "chat", provider: "empero", model: "empero/otter-alpha" }),
    });
    expect(applied.status).toBe(200);
    expect(changes).toEqual([{ role: "chat", model: "empero/empero/otter-alpha" }]);
    handle.stop();
  });
});

describe("the dashboard's own look and its empty model", () => {
  test("it loads the page's stylesheet, so one scrollbar definition covers both", async () => {
    const { handle } = ui();
    const css = await fetch(`${handle.url.replace(/#.*$/, "")}thread.css`);
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toContain("text/css");
    const body = await css.text();
    // Minified, so the check is on the selectors and the property, not spacing.
    expect(body).toContain(".scroll-area::-webkit-scrollbar");
    // Minified to a hex with alpha, so match the colour and not the notation.
    // The scrollbar is page furniture: the muted ink, not the accent, because a
    // bright bar down the side of the transcript pulls the eye off the message.
    expect(body).toMatch(/scrollbar-color:#b9acb2[0-9a-f]{2} transparent/);
    expect(body).not.toMatch(/scrollbar-color:#e7a6b6/);
    handle.stop();
  });

  test("a role with no model says why, in the same words the page uses", async () => {
    const store = new FileSecretStore(mkdtempSync(join(tmpdir(), "eva-ui-")));
    const handle = startUi({
      store,
      // No chat role at all: the state that used to be a bare "no model".
      config: config({
        roles: { worker: { model: "stub/echo" } },
        providers: { stub: { kind: "stub", models: ["echo"] } },
      }),
      port: 0,
    });
    const roles = await (
      await fetch(`${handle.url.replace(/#.*$/, "")}api/roles`, { headers: { "x-eva-session": handle.token } })
    ).json() as { problem: Record<string, string | null>; active: Record<string, string | null> };
    expect(roles.active.chat).toBeNull();
    expect(roles.problem.chat).toContain("no model is set for the chat role");
    expect(roles.problem.worker).toBeNull();
    handle.stop();
  });
});

describe("adding a provider from the dashboard", () => {
  const fakeModels = (ids: string[]) =>
    (async () => new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200 })) as unknown as typeof fetch;

  const dashboard = (fetchImpl: typeof fetch) => {
    const dir = mkdtempSync(join(tmpdir(), "eva-ui-providers-"));
    const store = new FileSecretStore(mkdtempSync(join(tmpdir(), "eva-ui-")));
    const baseConfig = config();
    const handle = startUi({
      store,
      config: mergeProviders(baseConfig, { providers: {} }).config,
      baseConfig,
      providerFile: join(dir, "providers.json"),
      modelCache: join(dir, "models.json"),
      fetch: fetchImpl,
      port: 0,
    });
    return { store, handle, dir, origin: `http://127.0.0.1:${handle.port}` };
  };

  test("a provider and its key are stored apart, and it appears with its models", async () => {
    const { store, handle, dir, origin } = dashboard(fakeModels(["fast-1", "fast-2"]));
    const added = await fetch(`${origin}/api/providers`, {
      method: "POST",
      headers: jsonHeaders(handle.token, origin),
      body: JSON.stringify({ name: "my-host", baseURL: "https://api.my-host.example/v1", key: "sk-secret-value" }),
    });
    expect(added.status).toBe(200);

    const file = readFileSync(join(dir, "providers.json"), "utf8");
    expect(JSON.parse(file).providers["my-host"].baseURL).toBe("https://api.my-host.example/v1");
    // The key went to the store, never to the file.
    expect(file).not.toContain("sk-secret-value");
    expect(store.has("MY_HOST_API_KEY")).toBe(true);

    // It is in the switcher straight away, with the ids discovery found.
    const roles = (await (
      await fetch(`${origin}/api/roles`, { headers: { "x-eva-session": handle.token } })
    ).json()) as { providers: Array<{ name: string; models: string[]; keySet: boolean }> };
    expect(roles.providers.find((p) => p.name === "my-host")).toMatchObject({
      models: ["fast-1", "fast-2"],
      keySet: true,
    });
    handle.stop();
  });

  test("a name the catalog already has is refused with the way to use it", async () => {
    const { handle, origin } = dashboard(fakeModels(["x"]));
    const refused = await fetch(`${origin}/api/providers`, {
      method: "POST",
      headers: jsonHeaders(handle.token, origin),
      body: JSON.stringify({ name: "groq", baseURL: "https://api.groq.com/openai/v1", key: "sk-x" }),
    });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain("in the catalog already");
    handle.stop();
  });

  test("a paid model with no price is refused, not counted as free", async () => {
    const store = new FileSecretStore(mkdtempSync(join(tmpdir(), "eva-ui-")));
    store.set("EMPERO_API_KEY", "sk-test");
    const handle = startUi({
      store,
      config: config({
        providers: {
          empero: {
            kind: "openai-compatible",
            apiKey: "env:EMPERO_API_KEY",
            baseURL: "https://api.empero.org/v1",
            models: ["empero/otter-alpha"],
          },
        },
      }),
      port: 0,
    });
    const origin = `http://127.0.0.1:${handle.port}`;
    const refused = await fetch(`${origin}/api/roles`, {
      method: "POST",
      headers: jsonHeaders(handle.token, origin),
      body: JSON.stringify({ role: "chat", provider: "empero", model: "empero/otter-alpha" }),
    });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain("no price line");
    handle.stop();
  });
});

describe("the dashboard, with a pool of keys", () => {
  test("shows every key as a slot with its state, and never the value", async () => {
    const dir = mkdtempSync(join(tmpdir(), "eva-ui-pool-"));
    const providerFile = join(dir, "providers.json");
    writeFileSync(
      providerFile,
      JSON.stringify({
        providers: {
          pool: { baseURL: "https://api.test/v1", kind: "openai-compatible", models: ["m"], keys: ["POOL_KEY_A", "POOL_KEY_B"] },
        },
      }),
    );
    const store = new FileSecretStore(mkdtempSync(join(tmpdir(), "eva-ui-pool-secrets-")));
    store.set("POOL_KEY_A", "value-of-key-a");
    store.set("POOL_KEY_B", "value-of-key-b");
    resetPools();
    const handle = startUi({
      store,
      config: config({
        providers: {
          pool: {
            kind: "openai-compatible",
            baseURL: "https://api.test/v1",
            apiKey: "env:POOL_KEY_A",
            models: ["m"],
            keys: ["POOL_KEY_A", "POOL_KEY_B"],
          },
        },
      }),
      providerFile,
      modelCache: join(dir, "models.json"),
      port: 0,
    });
    const rows = () =>
      fetch(`http://127.0.0.1:${handle.port}/api/providers`, { headers: { "x-eva-session": handle.token } })
        .then((response) => response.json())
        .then((body: unknown) => {
          const data = body as {
            providers: Array<{ name: string; keySet: boolean; slots: Array<{ name: string; state: string }> }>;
          };
          return data.providers.find((provider) => provider.name === "pool");
        });

    const before = await rows();
    expect(before?.keySet).toBe(true);
    expect(before?.slots.map((slot) => slot.name)).toEqual(["POOL_KEY_A", "POOL_KEY_B"]);
    expect(before?.slots.every((slot) => slot.state === "ready")).toBe(true);
    expect(JSON.stringify(before)).not.toContain("value-of-key");

    poolFor("pool", ["POOL_KEY_A", "POOL_KEY_B"]).cool("POOL_KEY_A", { reason: "429" });
    const after = await rows();
    expect(after?.slots[0]).toMatchObject({ name: "POOL_KEY_A", state: "cooling" });
    expect(after?.slots[1]).toMatchObject({ name: "POOL_KEY_B", state: "ready" });
    handle.stop();
    resetPools();
  });
});
