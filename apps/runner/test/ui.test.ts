/**
 * The dashboard, tested against a real bound server: the request contract, the
 * write path, and the one thing that must never happen, a value coming back.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSecretStore } from "@eva/secrets";
import { startUi } from "../src/ui";

function ui() {
  const store = new FileSecretStore(mkdtempSync(join(tmpdir(), "eva-ui-")));
  const writes: Array<{ name: string; action: string; surface: string }> = [];
  const handle = startUi({
    store,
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
    store.set("OPENAI_API_KEY", "sk-live-do-not-leak");
    const response = await fetch(`${base}api/secrets`, {
      headers: { "x-eva-session": handle.token },
    });
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).not.toContain("sk-live-do-not-leak");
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
