import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema, writeRoleOverride } from "@eva/config";
import {
  countFacts,
  createConversation,
  openDatabase,
  recordMessage,
  rememberFact,
} from "@eva/memory";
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

const fakeVoice = {
  available: { stt: true, tts: true },
  transcribe: async () => ({ text: "check the build", ms: 12 }),
  speak: async () => ({ audio: new Uint8Array([82, 73, 70, 70]), mime: "audio/wav", ms: 8 }),
};

describe("voice on the local page", () => {
  test("with no recogniser configured the page is offered nothing, and the route refuses", async () => {
    const handle = open();
    const state = (await (await get(handle, "/api/state")).json()) as { voice: { stt: boolean; tts: boolean } };
    expect(state.voice).toEqual({ stt: false, tts: false });
    // JSON on the upload route is a well-formed request that this build cannot
    // serve, which is a 409 rather than a refusal.
    expect((await post(handle, "/api/voice", {})).status).toBe(409);
    const audio = await fetch(`http://127.0.0.1:${handle.port}/api/voice`, {
      method: "POST",
      headers: {
        origin: `http://127.0.0.1:${handle.port}`,
        "x-eva-session": handle.token,
        "content-type": "audio/webm",
      },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(audio.status).toBe(409);
  });

  test("a clip comes back as text, the microphone is a state the runner owns, and speech is played from the runner", async () => {
    page = startPage({
      config,
      db: openDatabase(":memory:"),
      policy,
      port: 0,
      voice: fakeVoice,
    });
    const handle = page;

    // the page reports that the key is held; the runner decides what that means
    await post(handle, "/api/listening", { open: true });
    expect(handle.state()).toBe("listening");
    await post(handle, "/api/listening", { open: false });
    expect(handle.state()).toBe("idle");

    const clip = await fetch(`http://127.0.0.1:${handle.port}/api/voice`, {
      method: "POST",
      headers: {
        origin: `http://127.0.0.1:${handle.port}`,
        "x-eva-session": handle.token,
        "content-type": "audio/webm",
      },
      body: new Uint8Array([1, 2, 3, 4]),
    });
    expect(clip.status).toBe(200);
    expect(((await clip.json()) as { text: string }).text).toBe("check the build");

    const spoken = await post(handle, "/api/speak", { text: "done" });
    const { url } = (await spoken.json()) as { url: string };
    // The audio is served by the runner on the same session, not a blob the page made.
    expect((await fetch(`http://127.0.0.1:${handle.port}${url}`)).status).toBe(403);
    const audio = await fetch(`http://127.0.0.1:${handle.port}${url}?t=${handle.token}`);
    expect(audio.status).toBe(200);
    expect(new Uint8Array(await audio.arrayBuffer())).toEqual(new Uint8Array([82, 73, 70, 70]));

    await post(handle, "/api/playback", { playing: true });
    expect(handle.state()).toBe("speaking");
    await post(handle, "/api/playback", { playing: false });
    expect(handle.state()).toBe("idle");
  });

  test("a recogniser that fails puts the page in error with the reason, not a silent nothing", async () => {
    page = startPage({
      config,
      db: openDatabase(":memory:"),
      policy,
      port: 0,
      voice: {
        available: { stt: true, tts: false },
        transcribe: async () => {
          throw new Error("ffmpeg exited 1: no such file");
        },
      },
    });
    const handle = page;
    const response = await fetch(`http://127.0.0.1:${handle.port}/api/voice`, {
      method: "POST",
      headers: {
        origin: `http://127.0.0.1:${handle.port}`,
        "x-eva-session": handle.token,
        "content-type": "audio/webm",
      },
      body: new Uint8Array([9]),
    });
    expect(response.status).toBe(502);
    expect(handle.state()).toBe("error");
  });
});

describe("the page's telemetry", () => {
  test("shows the model actually in force, override included, so it cannot disagree with the runner", async () => {
    const rolesPath = join(mkdtempSync(join(tmpdir(), "eva-page-roles-")), "roles.json");
    const withRoles = ConfigSchema.parse({
      roles: { chat: { model: "stub/echo" }, worker: { model: "stub/echo" } },
      workspaceRoot: "/tmp/eva-page-ws",
      overrides: { roles: rolesPath },
      providers: { stub: { kind: "stub", models: ["echo", "second"] } },
    });
    page = startPage({ config: withRoles, db: openDatabase(":memory:"), policy, port: 0 });
    const handle = page;

    const before = (await (await get(handle, "/api/state")).json()) as { model: string };
    expect(before.model).toBe("stub/echo");

    writeRoleOverride(rolesPath, { chat: "stub/second" });
    const after = (await (await get(handle, "/api/state")).json()) as { model: string };
    expect(after.model).toBe("stub/second");
  });
});

describe("an override the runner had to ignore", () => {
  test("the page is told the model in force and why the file was skipped", async () => {
    const dir = mkdtempSync(join(tmpdir(), "eva-page-roles-"));
    const rolesPath = join(dir, "roles.json");
    // A hand-written file naming a provider this config does not have.
    require("node:fs").writeFileSync(rolesPath, JSON.stringify({ chat: "ghost/model-x" }));
    const withOverride = ConfigSchema.parse({
      roles: { chat: { model: "stub/echo" }, worker: { model: "stub/echo" } },
      workspaceRoot: "/tmp/eva-page-ws",
      overrides: { roles: rolesPath },
    });
    page = startPage({ config: withOverride, db: openDatabase(":memory:"), policy, port: 0 });
    const state = (await (await get(page, "/api/state")).json()) as { model: string; override: string | null };
    // The config's model answers, and the page can say why the file was skipped.
    expect(state.model).toBe("stub/echo");
    expect(state.override).toContain("ghost");
  });
});

describe("the page a fresh clone serves", () => {
  test("every script and stylesheet the page names is served, not a 500", async () => {
    const handle = open();
    const html = await (await get(handle, "/")).text();
    const assets = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((match) => match[1] as string);
    // The page loads its transcript, dialog and controls as separate bundles. A
    // missing one used to take the whole page down silently, and the page still
    // said "no messages yet" over it, which reads as an empty chat.
    expect(assets.length).toBeGreaterThan(3);
    const failures: string[] = [];
    for (const asset of assets) {
      const response = await get(handle, asset);
      if (response.status !== 200) failures.push(`${asset} -> ${response.status}`);
    }
    expect(failures).toEqual([]);
  });
});

describe("deleting a chat", () => {
  test("removes the conversation and its messages, and leaves the facts it taught", async () => {
    const db = openDatabase(":memory:");
    const conversationId = createConversation(db, "cli", "a chat to delete");
    recordMessage(db, { conversationId, role: "user", content: "remember I like short answers" });
    recordMessage(db, { conversationId, role: "assistant", content: "noted" });
    rememberFact(db, { kind: "preference", text: "Prefers short answers." });

    page = startPage({ config, db, policy, port: 0 });
    const handle = page;
    const state = (await (await get(handle, "/api/state")).json()) as {
      conversations: Array<{ id: string; messages: number }>;
    };
    expect(state.conversations.map((chat) => chat.id)).toContain(conversationId);
    expect(state.conversations[0]?.messages).toBe(2);

    const removed = await post(handle, "/api/conversations/delete", { id: conversationId });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ id: conversationId, messages: 2, runs: 0 });

    const after = (await (await get(handle, "/api/state")).json()) as { conversations: Array<{ id: string }> };
    expect(after.conversations.map((chat) => chat.id)).not.toContain(conversationId);
    // The fact survives: what eva learned is not the chat it learned it in.
    expect(countFacts(db)).toBe(1);
  });
});
