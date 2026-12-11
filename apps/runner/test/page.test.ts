import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
import { ensureBundle } from "../src/page-bundle";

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
    expect(await html.text()).toContain("id=\"face\"");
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

describe("the page's build", () => {
  const uiDir = join(import.meta.dir, "../../ui");

  test("a built page is served as it stands, without rebuilding", () => {
    const ready = ensureBundle(uiDir);
    expect(ready.built).toBe(false);
    expect(ready.version).toMatch(/^[a-f0-9]{64}$/);
  });

  test("a missing bundle is built before it is served", () => {
    const dir = mkdtempSync(join(tmpdir(), "eva-rebuild-"));
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "island.tsx"), "export const a = 1;\n");
    // A build script that does what the real one does: version from the sources,
    // baked into the bundle, recorded next to it.
    writeFileSync(
      join(dir, "build.ts"),
      [
        `import { sourceHashes, versionOf } from ${JSON.stringify(join(uiDir, "bundle.ts"))};`,
        `const root = new URL(".", import.meta.url).pathname;`,
        `const version = versionOf(sourceHashes(root));`,
        `await Bun.write(root + "dist/page.js", version);`,
        `await Bun.write(root + "dist/thread.css", "");`,
        `await Bun.write(root + "dist/build.json", JSON.stringify({ version, sources: sourceHashes(root) }));`,
      ].join("\n"),
    );
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "t", scripts: { build: "bun run build.ts" } }));
    const ready = ensureBundle(dir);
    expect(ready.built).toBe(true);
    expect(readFileSync(join(dir, "dist", "page.js"), "utf8")).toBe(ready.version);
  });

  test("the page carries the version of the bundles it is serving", async () => {
    const stamp = JSON.parse(readFileSync(join(uiDir, "dist/build.json"), "utf8")) as { version: string };
    const handle = open();
    const html = await (await fetch(`http://127.0.0.1:${handle.port}/`)).text();
    expect(html).toContain(`<meta name="eva-bundle" content="${stamp.version}">`);
    // The placeholder is never served as-is: an unfilled one would make every
    // bundle look like a mismatch.
    expect(html).not.toContain("__EVA_BUNDLE_VERSION__");
  });

  test("rebuilds a stale page, and refuses with one line only when the build fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "eva-stale-"));
    mkdirSync(join(dir, "dist"), { recursive: true });
    for (const name of ["page.js", "thread.css"]) writeFileSync(join(dir, "dist", name), "");
    writeFileSync(join(dir, "page.html"), "<html></html>");
    writeFileSync(
      join(dir, "dist", "build.json"),
      JSON.stringify({ version: "0000stale", sources: {} }),
    );
    expect(() => startPage({ config, db: openDatabase(":memory:"), policy, port: 0, uiDir: dir })).toThrow(
      /stale: apps\/ui\/src changed after they were built/,
    );
    expect(() => startPage({ config, db: openDatabase(":memory:"), policy, port: 0, uiDir: dir })).toThrow(
      /bun run build:ui/,
    );
  });

  test("rebuilds a page with no bundles at all, and says which command if it cannot", () => {
    const dir = mkdtempSync(join(tmpdir(), "eva-nobundle-"));
    expect(() => startPage({ config, db: openDatabase(":memory:"), policy, port: 0, uiDir: dir })).toThrow(
      /run `bun run build:ui`, then start again/,
    );
  });
});

/**
 * The bug he hit: a step that needs three tools raises three cards at once, and
 * with a single card slot the second overwrote the first, whose promise was then
 * dropped and the run waited forever on a card nobody could answer. The turn has
 * to answer the question after every card is allowed.
 */
describe("several cards in one step", () => {
  const chunk = (delta: Record<string, unknown>, finish: string | null) =>
    `data: ${JSON.stringify({
      id: "c1",
      object: "chat.completion.chunk",
      created: 0,
      model: "loop",
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;

  test("all three can be allowed, and the turn still answers", async () => {
    let modelCalls = 0;
    const loop = Bun.serve({
      port: 0,
      fetch: async (request) => {
        if (!request.url.includes("/chat/completions")) {
          return Response.json({ data: [{ id: "loop" }] });
        }
        modelCalls += 1;
        const body = (await request.json()) as { messages?: Array<{ role: string }> };
        const toolResults = (body.messages ?? []).filter((message) => message.role === "tool").length;
        const paths = ["/etc/os-release", "/etc/hostname", "/etc/hosts"];
        let text: string;
        if (toolResults < 3) {
          text =
            chunk({
              role: "assistant",
              tool_calls: paths.map((path, index) => ({
                index,
                id: `call_${index}`,
                type: "function",
                function: { name: "fs__read", arguments: JSON.stringify({ path }) },
              })),
            }, null) + chunk({}, "tool_calls");
        } else {
          text =
            chunk({ role: "assistant", content: "A weather tool is one file: a definition and a run function." }, null) +
            chunk({}, "stop");
        }
        return new Response(`${text}data: [DONE]\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    process.env.LOCAL_TOOLS_KEY = "test-key";
    const localConfig = ConfigSchema.parse({
      roles: { chat: { model: "local-tools/loop" }, worker: { model: "local-tools/loop" } },
      workspaceRoot: "/tmp/eva-page-ws",
      providers: {
        "local-tools": {
          baseURL: `http://127.0.0.1:${loop.port}/v1`,
          kind: "openai-compatible",
          models: ["loop"],
          keys: ["LOCAL_TOOLS_KEY"],
        },
      },
    });
    page = startPage({ config: localConfig, db: openDatabase(":memory:"), policy, port: 0, cardTimeoutMs: 20_000 });
    const handle = page;

    const sent = await post(handle, "/api/message", { text: "how do I add a weather tool?" });
    expect(sent.status).toBe(200);

    const allowed = new Set<string>();
    let snapshot = (await (await get(handle, "/api/state")).json()) as {
      state: string;
      cards: Array<{ id: string; hash: string }>;
      transcript: Array<{ role: string; content: string }>;
    };
    for (let tick = 0; tick < 200; tick += 1) {
      snapshot = (await (await get(handle, "/api/state")).json()) as typeof snapshot;
      for (const card of snapshot.cards ?? []) {
        if (allowed.has(card.id)) continue;
        allowed.add(card.id);
        const answer = await post(handle, "/api/decision", { id: card.id, hash: card.hash, decision: "allow" });
        expect(answer.status).toBe(200);
      }
      if (snapshot.state === "idle" && snapshot.transcript.some((turn) => turn.role === "assistant")) break;
      await Bun.sleep(50);
    }

    // Three tools, three cards, and the turn went back to the model afterwards.
    expect(allowed.size).toBe(3);
    expect(modelCalls).toBe(2);
    const answer = snapshot.transcript.filter((turn) => turn.role === "assistant").at(-1)?.content ?? "";
    expect(answer).toContain("A weather tool is one file");
    expect(handle.state()).toBe("idle");
    loop.stop(true);
  }, 30_000);
});
