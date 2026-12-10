import { afterEach, describe, expect, test } from "bun:test";
import { ConfigSchema } from "@eva/config";
import { openDatabase } from "@eva/memory";
import type { PolicyContext } from "@eva/tools";
import { startPage, type PageHandle } from "../src/page";

const config = ConfigSchema.parse({
  roles: { chat: { model: "stub/echo" }, worker: { model: "stub/echo" } },
  workspaceRoot: "/tmp/eva-page-ws",
});

const policy: PolicyContext = {
  channel: "cli",
  workspaceRoot: "/tmp/eva-page-ws",
  mediumAtKeyboard: "auto",
  shellAllowlist: ["ls"],
};

let page: PageHandle | null = null;
afterEach(() => {
  page?.stop();
  page = null;
});

const open = () => {
  page = startPage({ config, db: openDatabase(":memory:"), policy, port: 0, cardTimeoutMs: 5_000 });
  return page;
};

const post = (handle: PageHandle, path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`http://127.0.0.1:${handle.port}${path}`, {
    method: "POST",
    headers: {
      origin: `http://127.0.0.1:${handle.port}`,
      "x-eva-session": handle.token,
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });

const get = (handle: PageHandle, path: string, headers: Record<string, string> = {}) =>
  fetch(`http://127.0.0.1:${handle.port}${path}`, {
    headers: { "x-eva-session": handle.token, ...headers },
  });

describe("the local page", () => {
  test("serves the page without a token, and nothing else without one", async () => {
    const handle = open();
    const html = await fetch(`http://127.0.0.1:${handle.port}/`);
    expect(html.status).toBe(200);
    expect(await html.text()).toContain("id=\"orb\"");
    expect((await get(handle, "/api/state", { "x-eva-session": "" })).status).toBe(403);
  });

  test("a request from another origin, or without the session token, is refused", async () => {
    const handle = open();
    expect((await post(handle, "/api/message", { text: "hi" }, { origin: "http://evil.test" })).status).toBe(403);
    expect((await post(handle, "/api/message", { text: "hi" }, { "x-eva-session": "nope" })).status).toBe(403);
    expect(
      (await post(handle, "/api/message", { text: "hi" }, { "content-type": "text/plain" })).status,
    ).toBe(403);
    expect((await post(handle, "/api/message", { text: "" })).status).toBe(400);
  });

  test("a card is minted by the runner, and a decision without its hash is refused", async () => {
    const handle = open();
    await post(handle, "/api/message", { text: "run hostname" });
    let card: { id: string; hash: string } | null = null;
    for (let attempt = 0; attempt < 40 && !card; attempt += 1) {
      const state = (await (await get(handle, "/api/state")).json()) as { card: { id: string; hash: string } | null };
      card = state.card;
      if (!card) await Bun.sleep(50);
    }
    expect(card).not.toBeNull();
    expect(card?.hash).toMatch(/^[a-f0-9]{64}$/);

    // A card the page invented has an id nobody minted, and a wrong hash is
    // refused even when the id is right.
    expect((await post(handle, "/api/decision", { id: "card_made_up", hash: card!.hash, decision: "allow" })).status).toBe(409);
    expect((await post(handle, "/api/decision", { id: card!.id, hash: "0".repeat(64), decision: "allow" })).status).toBe(403);
    expect((await post(handle, "/api/decision", { id: card!.id, hash: card!.hash, decision: "maybe" })).status).toBe(400);

    // The real decision lands once, and the same decision again is a replay.
    const allowed = await post(handle, "/api/decision", { id: card!.id, hash: card!.hash, decision: "deny" });
    expect(allowed.status).toBe(200);
    const replay = await post(handle, "/api/decision", { id: card!.id, hash: card!.hash, decision: "allow" });
    expect(replay.status).toBe(409);
  }, 15_000);

  test("the state the page renders comes from the runner, and a stop is recorded", async () => {
    const handle = open();
    expect(handle.state()).toBe("idle");
    await post(handle, "/api/message", { text: "run hostname" });
    // thinking first, then the card: the state is whatever the runner last said.
    for (let attempt = 0; attempt < 60 && handle.state() !== "waiting_approval"; attempt += 1) {
      await Bun.sleep(50);
    }
    expect(handle.state()).toBe("waiting_approval");
    expect((await post(handle, "/api/stop", {})).status).toBe(200);
  }, 15_000);
});
