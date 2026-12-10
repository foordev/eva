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
import { ask, type AgentEvent, type ApprovalRequest } from "@eva/core";
import { expandHome, type EvaConfig } from "@eva/config";
import {
  countFacts,
  pendingWakes,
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
  runs: Array<Record<string, unknown>>;
  transcript: Array<{ role: string; content: string; created_at: string }>;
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
  "/orb.js": "orb.js",
  "/preview.html": "preview.html",
  "/preview.js": "preview.js",
  "/preview.css": "preview.css",
};

export function startPage(options: PageOptions): PageHandle {
  const token = options.token ?? randomBytes(24).toString("base64url");
  // A second secret, never shown: it signs cards, so a page that learns a card's
  // fields still cannot produce a hash for a card of its own.
  const cardKey = randomBytes(32);
  const cardTimeoutMs = options.cardTimeoutMs ?? 60_000;
  const uiDir = options.uiDir ?? new URL("../../ui/", import.meta.url).pathname;
  let port = options.port ?? 7789;

  let seq = 0;
  let state: UiState = "idle";
  let runId: string | null = null;
  let card: Card | null = null;
  const transcript: Array<{ role: string; content: string; created_at: string }> = [];
  const clients = new Set<(chunk: string) => void>();
  let pending: { id: string; resolve: (approved: boolean) => void; timer: ReturnType<typeof setTimeout> } | null =
    null;
  let currentRun: AbortController | null = null;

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
    if (state === next && detail === undefined) return;
    state = next;
    seq += 1;
    send({ type: "state", seq, state, runId, detail: detail ?? null });
  };

  const snapshot = (): Snapshot => ({
    seq,
    state,
    runId,
    card,
    runs: runsSummary(options.db, 6) as Array<Record<string, unknown>>,
    transcript: transcript.slice(-40),
  });

  const meta = () => ({
    model: options.config.roles.chat?.model ?? "no model",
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
    card = { ...unsigned, hash: hashCard(unsigned) };
    setState("waiting_approval", `${request.tool} needs a decision`);
    send({ type: "card", card });

    return new Promise((resolve) => {
      const finish = (approved: boolean, by: string) => {
        if (pending?.id === id) {
          clearTimeout(pending.timer);
          pending = null;
        }
        card = null;
        send({ type: "card-cleared", id });
        setState(approved ? "acting" : "idle");
        resolve({ approved, by });
      };
      const timer = setTimeout(() => finish(false, "ui:timeout"), cardTimeoutMs);
      pending = { id, resolve: (approved) => finish(approved, "ui:keyboard"), timer };
    });
  };

  const run = async (text: string) => {
    const controller = new AbortController();
    currentRun = controller;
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
          onText: (delta) => send({ type: "text", delta }),
          onEvent: (event: AgentEvent) => {
            if (event.type === "tool-phase") {
              setState(event.phase === "start" ? "acting" : "thinking", event.tool);
            }
            if (event.type === "fallback") setState("thinking", `fallback to ${event.to}`);
            if (event.type === "run") {
              runId = event.runId;
              send({ type: "run", runId: event.runId });
            }
          },
        },
        text,
      );
      transcript.push({
        role: "assistant",
        content: result.text,
        created_at: new Date().toISOString(),
      });
      send({ type: "message-end", runId: result.runId, stoppedBy: result.stoppedBy });
      setState("idle");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      send({ type: "message-end", error: message });
      setState("error", message);
      setTimeout(() => {
        if (state === "error") setState("idle");
      }, 4000);
    } finally {
      currentRun = null;
      send({ type: "runs", runs: runsSummary(options.db, 6) });
    }
  };

  const decide = async (body: { id?: unknown; hash?: unknown; decision?: unknown }) => {
    const id = typeof body.id === "string" ? body.id : "";
    const hash = typeof body.hash === "string" ? body.hash : "";
    const decision = body.decision === "allow" ? "allow" : body.decision === "deny" ? "deny" : "";
    if (!id || !hash || !decision) return json({ error: "bad request" }, 400);
    if (!card || card.id !== id) return json({ error: "no such card" }, 409);
    if (Date.now() > card.expiresAt) return json({ error: "card expired" }, 409);
    const a = Buffer.from(card.hash, "utf8");
    const b = Buffer.from(hash, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) return json({ error: "hash" }, 403);
    if (!pending) return json({ error: "nothing is waiting" }, 409);
    pending.resolve(decision === "allow");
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
        const body = readFileSync(`${uiDir}${asset}`, "utf8");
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

    // Loopback is not enough on its own: any page in this browser can reach it.
    const host = request.headers.get("host") ?? "";
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return json({}, 403);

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
      if (!type.startsWith("application/json")) return json({}, 403);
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
