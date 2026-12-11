/**
 * The local page: the interface eva actually has.
 *
 * One loopback server, one session token, one event stream. The page renders
 * what it is told and nothing else: the state comes from the run state machine,
 * the cards are minted here with a hash the page cannot compute, and a decision
 * is accepted only with that hash, once, before the timeout.
 *
 * What it deliberately is not: a way to approve anything without the card, a
 * place to paste keys (that is the dashboard, a separate route with its own
 * contract), and a surface that can show the microphone open, because the mic
 * is only ever opened by a push-to-talk gesture the runner sees.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { ask, createVoice, type AgentEvent, type ApprovalRequest, type Voice } from "@eva/core";
import { activeModel, modelProblem, runtimeConfig, expandHome, type EvaConfig } from "@eva/config";
import { ensureBundle } from "./page-bundle";
import { readInventory, renderInventory } from "./inventory";
import {
  countFacts,
  deleteConversation,
  pendingWakes,
  recentConversations,
  recentMessageRows,
  runsSummary,
  type EvaDatabase,
} from "@eva/memory";
import type { SecretStore } from "@eva/secrets";
import type { PolicyContext } from "@eva/tools";

export type UiState =
  | "offline"
  | "idle"
  | "listening"
  | "thinking"
  | "acting"
  | "waiting_approval"
  | "waiting"
  | "speaking"
  | "error";

export type Card = {
  id: string;
  hash: string;
  tool: string;
  tier: string;
  rule: string;
  reason: string;
  input: unknown;
  childRunId?: string;
  job?: string;
  /** Epoch ms after which the card is dead. */
  expiresAt: number;
};

export type PageOptions = {
  config: EvaConfig;
  db: EvaDatabase;
  store?: SecretStore;
  policy: PolicyContext;
  port?: number;
  token?: string;
  /** Approval timeout in ms. Past it the card denies itself. */
  cardTimeoutMs?: number;
  /** Where the static files live. Defaults to apps/ui next to this source. */
  uiDir?: string;
  /** Voice, injectable so the contract can be tested without a recogniser. */
  voice?: Voice;
};

export type PageHandle = {
  url: string;
  token: string;
  port: number;
  state: () => UiState;
  stop: () => void;
};

type Snapshot = {
  seq: number;
  state: UiState;
  runId: string | null;
  card: Card | null;
  /** Every card waiting for a decision, oldest first. */
  cards: Card[];
  runs: Array<Record<string, unknown>>;
  conversations: Array<{
    id: string;
    title: string | null;
    channel: string;
    created_at: string;
    last_message_at: string | null;
    messages: number;
  }>;
  transcript: Array<{ role: string; content: string; created_at: string }>;
  /** A provider wait in progress, so a page opened mid-wait shows the countdown. */
  waiting: {
    provider: string;
    askedMs: number;
    waitMs: number;
    attempt: number;
    attempts: number;
    remainingMs: number;
    capped: boolean;
  } | null;
  /** The chat the transcript is showing, so the rail can mark it. */
  openId: string | null;
  /** The last failure, or null. A reload after a failed run still gets told. */
  error: string | null;
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const STATIC: Record<string, string> = {
  "/": "page.html",
  "/style.css": "style.css",
  "/app.js": "app.js",
  "/face.js": "face.js",
  "/face.css": "face.css",
  "/preview.html": "preview.html",
  "/preview.js": "preview.js",
  "/preview.css": "preview.css",
  // The React build of the chat column: shadcn's AI Elements message list.
  // Built by `bun run build` in apps/ui, so it is absent from a bare checkout.
  "/page.js": "dist/page.js",
  "/thread.css": "dist/thread.css",
};

export function startPage(options: PageOptions): PageHandle {
  const token = options.token ?? randomBytes(24).toString("base64url");
  // A second secret, never shown: it signs cards, so a page that learns a card's
  // fields still cannot produce a hash for a card of its own.
  const cardKey = randomBytes(32);
  const cardTimeoutMs = options.cardTimeoutMs ?? 60_000;
  const uiDir = options.uiDir ?? new URL("../../ui/", import.meta.url).pathname;
  // The build output is not tracked, so it is built here when it is missing or
  // older than the page sources, and this refuses with one line if that fails.
  // A page that half-works is worse than one that does not start: every symptom
  // it shows lies about its cause.
  const bundle = ensureBundle(uiDir);
  const voice = options.voice ?? createVoice({ config: options.config });
  // Rendered speech is kept in memory just long enough to be played, and never
  // written to disk: it is the answer read out loud, not a file.
  const clips = new Map<string, { audio: Uint8Array; mime: string; at: number }>();
  let transcribing: AbortController | null = null;
  let port = options.port ?? 7789;

  let seq = 0;
  let state: UiState = "idle";
  /** The wait in progress, if any, so a page opened mid-wait can show it. */
  let waiting: { provider: string; askedMs: number; waitMs: number; attempt: number; attempts: number; until: number } | null = null;
  let runId: string | null = null;
  /**
   * Every card waiting for a decision, by id. One step can ask for several tools
   * at once: a model may call three tools in a single message, and the SDK runs
   * them together. With a single slot the second card overwrote the first, the
   * first call's promise was dropped with it, and the run waited forever on a
   * card that was no longer on screen. That is the run that "just stopped".
   */
  const cards = new Map<string, Card>();
  const transcript: Array<{ role: string; content: string; created_at: string }> = [];
  const clients = new Set<(chunk: string) => void>();
  const pending = new Map<
    string,
    { resolve: (answer: { approved: boolean; by: string }) => void; timer: ReturnType<typeof setTimeout> }
  >();
  let currentRun: AbortController | null = null;
  let conversationInFlight: string | null = null;
  /**
   * The conversation the page is showing. A reopened chat is continued by the
   * next message rather than forked into a new one, which is what a person
   * means when they click an old chat and carry on typing.
   */
  let openId: string | null = null;
  /** The last run's failure, so a page opened afterwards can still say what broke. */
  let lastError: string | null = null;

  const send = (event: Record<string, unknown>) => {
    const chunk = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of [...clients]) {
      try {
        client(chunk);
      } catch {
        clients.delete(client);
      }
    }
  };

  const setState = (next: UiState, detail?: string) => {
    // Any state that is not "waiting" ends the wait, so a page opened later
    // never shows a countdown for a wait that is over.
    if (next !== "waiting") waiting = null;
    if (state === next && detail === undefined) return;
    state = next;
    seq += 1;
    send({ type: "state", seq, state, runId, detail: detail ?? null });
  };

  const snapshot = (): Snapshot => ({
    seq,
    waiting: waiting
      ? {
          provider: waiting.provider,
          askedMs: waiting.askedMs,
          waitMs: waiting.waitMs,
          attempt: waiting.attempt,
          attempts: waiting.attempts,
          remainingMs: Math.max(0, waiting.until - Date.now()),
          capped: waiting.waitMs < waiting.askedMs,
        }
      : null,
    openId,
    error: lastError,
    state,
    runId,
    card: cards.values().next().value ?? null,
    cards: [...cards.values()],
    runs: runsSummary(options.db, 6) as Array<Record<string, unknown>>,
    conversations: recentConversations(options.db, 8),
    transcript: transcript.slice(-40),
  });

  const meta = () => ({
    voice: voice.available,
    // The model actually in force, override included, so the page and the
    // terminal cannot disagree about which one is answering.
    model: activeModel(options.config, "chat", options.store),
    // Why a roles override was ignored, when one was. Silence here is how a
    // person ends up staring at a model they did not choose.
    override: runtimeConfig(options.config, options.store).error ?? null,
    // Why the chat role has nothing to answer with, when it does not. A page that
    // says "no model" and nothing else sends a person looking in the wrong place.
    modelProblem: modelProblem(options.config, "chat", options.store),
    facts: countFacts(options.db),
    wakes: pendingWakes(options.db).length,
    workspace: expandHome(options.config.workspaceRoot),
  });

  const hashCard = (value: Omit<Card, "hash">): string =>
    createHmac("sha256", cardKey)
      .update(
        JSON.stringify([
          value.id,
          value.tool,
          value.tier,
          value.rule,
          value.reason,
          value.input,
          value.childRunId ?? null,
          value.job ?? null,
          value.expiresAt,
        ]),
      )
      .digest("hex");

  /**
   * Answer one card and let its tool call go. The run is still in flight while a
   * card is open, so the state only goes back to work once nothing is waiting:
   * a denial answers one tool call, it does not end the turn.
   */
  const settle = (id: string, approved: boolean, by: string): boolean => {
    const entry = pending.get(id);
    if (!entry) return false;
    clearTimeout(entry.timer);
    pending.delete(id);
    cards.delete(id);
    send({ type: "card-cleared", id });
    setState(
      cards.size > 0 ? "waiting_approval" : approved ? "acting" : "thinking",
      cards.size > 0 ? `${cards.size} more waiting for you` : undefined,
    );
    entry.resolve({ approved, by });
    return true;
  };

  /**
   * The approver handed to the agent. It mints a card, sends it, and waits for
   * a decision that carries the hash. No decision inside the timeout is a deny:
   * a card left open is not consent.
   */
  const approver = (request: ApprovalRequest): Promise<{ approved: boolean; by: string }> => {
    const id = `card_${randomBytes(9).toString("hex")}`;
    const expiresAt = Date.now() + cardTimeoutMs;
    const unsigned = {
      id,
      tool: request.tool,
      tier: request.tier,
      rule: request.rule,
      reason: request.reason,
      input: request.input,
      ...(request.childRunId ? { childRunId: request.childRunId } : {}),
      ...(request.job ? { job: request.job } : {}),
      expiresAt,
    };
    const minted: Card = { ...unsigned, hash: hashCard(unsigned) };
    cards.set(id, minted);
    setState(
      "waiting_approval",
      cards.size > 1 ? `${cards.size} tools need a decision` : `${request.tool} needs a decision`,
    );
    send({ type: "card", card: minted });

    return new Promise((resolve) => {
      const timer = setTimeout(() => settle(id, false, "ui:timeout"), cardTimeoutMs);
      pending.set(id, { resolve, timer });
    });
  };

  const run = async (text: string) => {
    const controller = new AbortController();
    currentRun = controller;
    lastError = null;
    transcript.push({ role: "user", content: text, created_at: new Date().toISOString() });
    send({ type: "message", role: "user", text });
    setState("thinking", "a model call is in flight");
    try {
      const result = await ask(
        {
          config: options.config,
          db: options.db,
          approve: approver,
          policy: options.policy,
          ...(options.store ? { secrets: options.store } : {}),
          signal: controller.signal,
          ...(openId ? { conversationId: openId } : {}),
          onText: (delta) => send({ type: "text", delta }),
          onEvent: (event: AgentEvent) => {
            if (event.type === "tool-phase") {
              setState(event.phase === "start" ? "acting" : "thinking", event.tool);
            }
            if (event.type === "fallback") setState("thinking", `fallback to ${event.to}`);
            // A denied tool call is not an ending: the run carries on with the
            // model told no. The transcript says so once, in the page's voice.
            if (event.type === "tool" && event.status === "denied") {
              send({ type: "note", text: `${event.tool} was denied (${event.rule}), so nothing ran` });
            }
            if (event.type === "waiting") {
              // A provider asked for time. Say so, and say how long, because a
              // run that is silently asleep looks exactly like a run that hung.
              waiting = {
                provider: event.provider,
                askedMs: event.askedMs,
                waitMs: event.waitMs,
                attempt: event.attempt,
                attempts: event.attempts,
                until: Date.now() + event.waitMs,
              };
              setState("waiting", `waiting ${Math.round(event.waitMs / 1000)}s on ${event.provider}`);
              send({
                type: "waiting",
                provider: event.provider,
                askedMs: event.askedMs,
                waitMs: event.waitMs,
                attempt: event.attempt,
                attempts: event.attempts,
                capped: event.waitMs < event.askedMs,
              });
            }
            if (event.type === "run") {
              runId = event.runId;
              send({ type: "run", runId: event.runId });
            }
          },
        },
        text,
      );
      conversationInFlight = result.conversationId;
      openId = result.conversationId;
      transcript.push({
        role: "assistant",
        content: result.text,
        created_at: new Date().toISOString(),
      });
      send({
        type: "message-end",
        runId: result.runId,
        stoppedBy: result.stoppedBy,
        maxSteps: options.config.loop.maxSteps,
      });
      setState("idle");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      lastError = message;
      send({ type: "message-end", error: message });
      // The state stays error until the next run starts, and the reason is in the
      // thread. A red flash nobody catches is the same as no message at all.
      setState("error", message);
    } finally {
      currentRun = null;
      // A run that ends with a card still open must not leave it on screen: its
      // tool call is gone, so the card would be a button that answers nobody.
      for (const id of [...pending.keys()]) settle(id, false, "run:ended");
      send({ type: "chats", chats: recentConversations(options.db, 8) });
    }
  };

  const decide = async (body: { id?: unknown; hash?: unknown; decision?: unknown }) => {
    const id = typeof body.id === "string" ? body.id : "";
    const hash = typeof body.hash === "string" ? body.hash : "";
    const decision = body.decision === "allow" ? "allow" : body.decision === "deny" ? "deny" : "";
    if (!id || !hash || !decision) return json({ error: "bad request" }, 400);
    const waiting = cards.get(id);
    if (!waiting) return json({ error: "no such card" }, 409);
    const a = Buffer.from(waiting.hash, "utf8");
    const b = Buffer.from(hash, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) return json({ error: "hash" }, 403);
    if (Date.now() > waiting.expiresAt) {
      settle(id, false, "ui:expired");
      return json({ error: "card expired" }, 409);
    }
    settle(id, decision === "allow", "ui:keyboard");
    return json({ id, decision });
  };

  const handler = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const origin = `http://127.0.0.1:${port}`;
    const loopbackOrigin = `http://localhost:${port}`;

    if (request.method !== "GET" && request.method !== "POST") return json({ error: "method" }, 405);

    const asset = STATIC[url.pathname];
    if (asset && request.method === "GET") {
      try {
        const file = readFileSync(`${uiDir}${asset}`, "utf8");
        // The page carries the version it belongs to, so a bundle built for
        // another page can tell and refuse instead of half-rendering.
        const body = asset.endsWith(".html") ? file.replaceAll("__EVA_BUNDLE_VERSION__", bundle.version) : file;
        const type = asset.endsWith(".html")
          ? "text/html; charset=utf-8"
          : asset.endsWith(".css")
            ? "text/css; charset=utf-8"
            : "text/javascript; charset=utf-8";
        return new Response(body, {
          headers: {
            "content-type": type,
            "cache-control": "no-store",
            "content-security-policy":
              "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'",
            "x-frame-options": "DENY",
            "referrer-policy": "no-referrer",
          },
        });
      } catch {
        return json({ error: "the page files are missing from this build" }, 500);
      }
    }

    // Rendered speech is fetched by the audio element, which cannot set a
    // header, so this route takes the token in the query like the stream does.
    if (url.pathname.startsWith("/audio/") && request.method === "GET") {
      const hostHeader = request.headers.get("host") ?? "";
      if (hostHeader !== `127.0.0.1:${port}` && hostHeader !== `localhost:${port}`) return json({}, 403);
      if (url.searchParams.get("t") !== token) return json({}, 403);
      const clip = clips.get(url.pathname.slice("/audio/".length));
      if (!clip) return json({ error: "no such clip" }, 404);
      return new Response(clip.audio, {
        headers: { "content-type": clip.mime, "cache-control": "no-store" },
      });
    }

    // Loopback is not enough on its own: any page in this browser can reach it.
    const host = request.headers.get("host") ?? "";
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return json({}, 403);

    // The inventory: one surface for what this eva can do, read from the runner's
    // own registry and config at request time. It is its own route rather than a
    // column on the page, because it answers a different question from the one
    // the page answers and it must not compete with the conversation.
    if (url.pathname === "/inventory" && request.method === "GET") {
      if (url.searchParams.get("t") !== token) return json({}, 403);
      const inventory = readInventory({
        config: options.config,
        policy: options.policy,
        ...(options.store ? { store: options.store } : {}),
        voice: voice.available,
        dashboardUrl: `http://127.0.0.1:7788`,
        pageUrl: `http://127.0.0.1:${port}/#${token}`,
      });
      return new Response(renderInventory(inventory, {
        config: options.config,
        policy: options.policy,
        ...(options.store ? { store: options.store } : {}),
        voice: voice.available,
        dashboardUrl: `http://127.0.0.1:7788`,
        pageUrl: `http://127.0.0.1:${port}/#${token}`,
      }), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
          "x-frame-options": "DENY",
          "referrer-policy": "no-referrer",
        },
      });
    }

    if (url.pathname === "/events" && request.method === "GET") {
      // EventSource cannot set a header, so the stream takes the token as a
      // query parameter. It is the same secret, checked the same way.
      if (url.searchParams.get("t") !== token) return json({}, 403);
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      // A closed tab must not take the runner with it: every write is guarded,
      // and a writer that fails is dropped from the set rather than left in it.
      let write: (chunk: string) => void = () => {};
      const stream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          write = (chunk: string) => {
            try {
              controller.enqueue(encoder.encode(chunk));
            } catch {
              clients.delete(write);
            }
          };
          write(
            `data: ${JSON.stringify({ type: "snapshot", snapshot: { ...snapshot(), ...meta() } })}\n\n`,
          );
          clients.add(write);
          // A real event, not an SSE comment: the page's watchdog listens for
          // messages, so a comment would leave it convinced the stream was dead.
          heartbeat = setInterval(() => write(`data: ${JSON.stringify({ type: "ping", seq })}\n\n`), 1000);
        },
        cancel() {
          clients.delete(write);
          if (heartbeat) clearInterval(heartbeat);
        },
      });
      return new Response(stream, {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
          connection: "keep-alive",
        },
      });
    }

    if (request.method === "POST") {
      const requestOrigin = request.headers.get("origin");
      if (!requestOrigin || (requestOrigin !== origin && requestOrigin !== loopbackOrigin)) {
        return json({}, 403);
      }
      if (request.headers.get("x-eva-session") !== token) return json({}, 403);
      const type = (request.headers.get("content-type") ?? "").toLowerCase();
      // JSON everywhere, except the one upload route, which takes an audio clip
      // and nothing else. No other content type gets through on any path.
      const audioUpload = url.pathname === "/api/voice" && type.startsWith("audio/");
      if (!type.startsWith("application/json") && !audioUpload) return json({}, 403);
    } else if (request.headers.get("x-eva-session") !== token) {
      return json({}, 403);
    }

    if (url.pathname === "/api/state" && request.method === "GET") return json({ ...snapshot(), ...meta() });

    if (url.pathname === "/api/message" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as { text?: unknown } | null;
      const text = typeof body?.text === "string" ? body.text.trim() : "";
      if (!text) return json({ error: "empty" }, 400);
      if (currentRun) return json({ error: "a run is already going" }, 409);
      void run(text);
      return json({ accepted: true });
    }

    if (url.pathname === "/api/decision" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      return decide(body ?? {});
    }

    if (url.pathname === "/api/listening" && request.method === "POST") {
      // The page reports a fact about the microphone (it is open, because the key
      // is held); the runner decides what that means for the state.
      if (!voice.available.stt) return json({ error: "no recogniser is configured" }, 409);
      const body = (await request.json().catch(() => null)) as { open?: unknown } | null;
      setState(body?.open === true ? "listening" : "idle");
      return json({ state });
    }

    if (url.pathname === "/api/voice" && request.method === "POST") {
      if (!voice.transcribe) return json({ error: "no recogniser is configured" }, 409);
      const mime = request.headers.get("content-type") ?? "application/octet-stream";
      const audio = new Uint8Array(await request.arrayBuffer());
      if (audio.byteLength === 0) return json({ error: "empty clip" }, 400);
      transcribing = new AbortController();
      try {
        // While this is pending the state stays listening: nothing else has
        // changed behaviour yet, so it does not get a seventh look.
        const result = await voice.transcribe(audio, mime);
        return json({ text: result.text, ms: result.ms });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setState("error", message);
        return json({ error: message }, 502);
      } finally {
        transcribing = null;
      }
    }

    if (url.pathname === "/api/voice/cancel" && request.method === "POST") {
      transcribing?.abort();
      setState("idle");
      return json({ cancelled: true });
    }

    if (url.pathname === "/api/speak" && request.method === "POST") {
      if (!voice.speak) return json({ error: "no voice is configured" }, 409);
      const body = (await request.json().catch(() => null)) as { text?: unknown } | null;
      const text = typeof body?.text === "string" ? body.text.trim() : "";
      if (!text) return json({ error: "nothing to say" }, 400);
      try {
        const speech = await voice.speak(text);
        const id = `clip_${randomBytes(6).toString("hex")}`;
        const now = Date.now();
        clips.set(id, { audio: speech.audio, mime: speech.mime, at: now });
        for (const [key, value] of clips) if (now - value.at > 120_000) clips.delete(key);
        return json({ id, url: `/audio/${id}`, ms: speech.ms });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return json({ error: message }, 502);
      }
    }

    if (url.pathname === "/api/playback" && request.method === "POST") {
      // Playback is a fact only the page knows, so the page reports it and the
      // runner turns it into a state. The state tracks the sound, not the request.
      const body = (await request.json().catch(() => null)) as { playing?: unknown } | null;
      setState(body?.playing === true ? "speaking" : "idle");
      return json({ state });
    }

    if (url.pathname === "/api/conversations/open" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
      const id = typeof body?.id === "string" ? body.id : "";
      if (!id) return json({ error: "no conversation given" }, 400);
      // The in-flight guard: loading another chat into the transcript while a
      // run is streaming into the one on screen would interleave two chats.
      if (currentRun) return json({ error: "a run is already going" }, 409);
      const rows = recentMessageRows(options.db, id, 40);
      if (rows.length === 0) return json({ error: "that chat has no messages" }, 404);
      transcript.length = 0;
      for (const row of rows) {
        transcript.push({ role: row.role, content: row.content, created_at: row.created_at });
      }
      openId = id;
      conversationInFlight = null;
      lastError = null;
      send({ type: "snapshot", snapshot: snapshot() });
      return json({ id, messages: rows.length });
    }

    if (url.pathname === "/api/conversations/delete" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
      const id = typeof body?.id === "string" ? body.id : "";
      if (!id) return json({ error: "no conversation given" }, 400);
      // Deleting the chat a run is writing into would leave that run recording
      // into a conversation that no longer exists, so it waits until the run ends.
      if (currentRun && conversationInFlight === id) {
        return json({ error: "that chat has a run in flight" }, 409);
      }
      const removed = deleteConversation(options.db, id);
      if (openId === id) {
        openId = null;
        transcript.length = 0;
        send({ type: "snapshot", snapshot: snapshot() });
      }
      send({ type: "chats", chats: recentConversations(options.db, 8) });
      return json({ id, ...removed });
    }

    if (url.pathname === "/api/stop" && request.method === "POST") {
      if (!currentRun) return json({ stopped: false });
      currentRun.abort();
      return json({ stopped: true });
    }

    return json({ error: "not found" }, 404);
  };

  const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: handler });
  port = server.port ?? port;
  return {
    url: `http://127.0.0.1:${port}/#${token}`,
    token,
    port,
    state: () => state,
    stop: () => server.stop(true),
  };
}

/** Where the page's knowledge of him is written, for the telemetry rail. */
export function knowledgePath(config: EvaConfig): string {
  const dir = config.memory.knowledgeDir;
  return dir === "~" ? homedir() : dir.startsWith("~/") ? `${homedir()}/${dir.slice(2)}` : expandHome(dir);
}
