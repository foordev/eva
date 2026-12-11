# Architecture

## Shape

```
  phone (Telegram)                hosted                      laptop
  ─────────────────               ────────────────            ──────────────────────────────
  "what's in ~/projects?"  ──▶  telegram webhook
                                       │
                                       ▼
                                   relay  ◀──── outbound WSS ────  runner  ──▶ policy ──▶ tools
                                 (no history)                        │                   (fs, shell,
                                       ▲                             │                    screen)
                                       └──── streamed answer ────────┤
                                                                     ▼
                                                                   core
                                                              (model calls, loop,
                                                               memory, approvals)
```

The laptop dials out. Nothing dials in. That single decision removes port forwarding, dynamic DNS and NAT problems, and it means the attack surface on my home network does not change when eva is running.

## Packages

```
apps/
  runner/      the process on the laptop: embeds core, executes tools, serves the local UI,
               ships as a systemd user unit and a single compiled Bun binary
  ui/          the local web UI (chat, runs, approvals, the orb). Plain React, no Electron
  relay/       Bun service: device pairing, authenticated WSS, job queue, Telegram webhook
packages/
  core/        agent loop, model routing, prompt assembly, run state machine
  tools/       tool definitions and zod schemas, split host-side and cloud-side
  protocol/    zod schemas for every runner <-> relay <-> channel message, versioned
  memory/      SQLite schema, migrations, retrieval
  config/      eva.config.ts schema, env loading, secret resolution
  integrations/ MCP client, server registry, our OAuth provider on libsecret, tool namespacing
```

A single repo, Bun workspaces (`"workspaces"` in the root `package.json`, `bun.lock` committed), TypeScript everywhere, zod at every boundary. No Node anywhere: no `node-pty`, no Electron, no `ts-node`.

### Bun, and the three places it is not Node

- **The vendor does not state Bun support for the SDK.** Bun is a supported package manager and `Bun.Terminal` (since v1.3.5) covers the PTY need that `node-pty` exists for on Node, but Vercel publishes no Bun support statement for the AI SDK and `vercel/ai` carries open Bun-specific bugs (3278, 12042). So "the SDK runs on Bun" is an M0 acceptance test rather than a documented fact. If it fails, the choices are pinning the SDK version, a Node sidecar for `core` alone, or another client library, and that is a decision taken at M0 with evidence: [open question 19](04-open-questions.md).
- **The SDK's DNS-pinned fetch transport does not run on Bun.** On Node the default download path for prompt and tool-result URLs validates and pins DNS through `guarded-fetch`; the SDK documents that this does not apply on Bun. Since eva fetches untrusted URLs, we own that layer: one `http.fetch` tool with a host allowlist, scheme checks and post-resolution IP checks, used everywhere instead of raw `fetch`.
- **Fetch error classification differs under Bun** (a known SDK issue: Bun fetch errors were not recognised as retryable). So retries and provider fallback live in our wrapper around the call, not in the SDK's error path.

That is the whole cost of Bun: two wrappers we would have written anyway for the egress allowlist, no Node compatibility layer, and one vendor claim we have to prove ourselves.

## The model layer

Everything goes through the Vercel AI SDK. Two facts make the provider story cheap:

- A model can be named by string, `"provider/model-id"`, so switching providers is a config edit, not a code change.
- Provider packages are interchangeable: `@ai-sdk/anthropic`, `@ai-sdk/openai`, `@ai-sdk/google`, plus `@ai-sdk/openai-compatible` for anything that speaks the OpenAI shape (Ollama, Groq, DeepSeek, xAI, OpenRouter). A single `@ai-sdk/gateway` key is the alternative when I do not want to manage one key per provider.

```ts
// eva.config.ts
import { defineConfig } from "@eva/config";

export default defineConfig({
  workspaceRoot: "~/eva-workspace",     // nothing outside this by default
  roles: {
    chat:    { model: "anthropic/<sonnet-class>", fallback: ["openai/<gpt-class>", "ollama/<local>"] },
    summary: { model: "openai/<mini-class>" },
    embed:   { model: "openai/<embedding-class>" },
    router:  { model: "groq/<fast-class>" },   // decides: chat, tool, or hand off
  },
  providers: {
    anthropic: { apiKey: "env:ANTHROPIC_API_KEY" },
    openai:    { apiKey: "env:OPENAI_API_KEY" },
    ollama:    { kind: "openai-compatible", baseURL: "http://127.0.0.1:11434/v1" },
  },
  policy: "policy.ts",
});
```

### The provider registry

A provider entry is either a name with a package of its own or one openai-compatible block. The block is the whole long tail: Ollama, LM Studio, vLLM, DeepSeek, Together, OpenRouter, Groq, or a gateway in front of any of them.

```ts
providers: {
  anthropic: { apiKey: "env:ANTHROPIC_API_KEY" },                  // built-in, no kind needed
  ollama:    { kind: "openai-compatible",                          // everything else looks like this
               baseURL: "http://127.0.0.1:11434/v1",
               modelId: "llama3.1" },                              // optional default, so a role can say "ollama"
  openrouter:{ kind: "openai-compatible",
               baseURL: "https://openrouter.ai/api/v1",
               apiKey: "env:OPENROUTER_API_KEY",
               headers: { "HTTP-Referer": "https://github.com/foordev/eva" } },
}
```

Three properties make this one code path rather than a growing list:

- **Same interface.** A custom provider is built with `createOpenAICompatible` and returns the same `LanguageModel` the built-ins do, so fallback, token accounting and the run row cannot tell them apart.
- **Same validation.** An entry that is not a built-in name and has no `kind: "openai-compatible"` is a config error, and a `baseURL` that is not http or https is refused. Nothing is inferred from a name that might mean something else next year.
- **Same secret rule.** `apiKey` must be `env:NAME`, the only accepted form, so a key cannot be pasted into a config file that gets committed.

A role is written `provider/model-id`, and only the **first** slash separates the two, so a provider whose model ids are namespaced (`empero/otter-alpha`) needs no renaming: `empero/empero/otter-alpha` resolves to provider `empero` and model `empero/otter-alpha`. The tidier form is to put the id in the provider block as `modelId` and name the provider alone in the role. The one thing to know is that `subagents.prices` is keyed by whatever the role actually says, so the two forms have different price keys.

### Changing the model without a restart

`eva.config.ts` is read once, at startup, and it stays the default. A model chosen in the dashboard goes into a small file beside the database (`~/.eva/roles.json`) that every run reads, so a switch takes effect on the next message. Deleting the file puts the config back in charge.

Four rules keep that from becoming a silent fallback:

- **The list is declared, not guessed.** A provider entry carries `models` (and `modelId` as its default), and the dashboard offers exactly those. A model a provider does not declare is refused with the list of what it does declare.
- **An unknown or empty provider is refused**, and so is a provider whose key reference resolves to nothing. A local endpoint with no key reference is fine, because it has nothing to resolve.
- **An override that no longer validates is ignored with the reason kept**, never applied half-way: delete a key and the config default answers again, and `eva status` says why the choice was dropped.
- **Every change is a row** in the same log as a key change: `role:chat`, the model, the surface, and the person, and never a value.

The point is that the runner and everything that displays it read the same function, so `eva status` and the page's telemetry cannot disagree about which model is answering.

### Tool names are translated at the provider boundary

Our tools are named with dots: `fs.read`, `agent.spawn`, `memory.remember`. That is the name in the tier table, the audit row and this document, and it stays that way, because a name is the only handle a reviewer has on what a row means.

Providers do not all accept it. OpenAI documents a function name as "a-z, A-Z, 0-9, or contain underscores and dashes, with a maximum length of 64"; Anthropic requires `^[a-zA-Z0-9_-]{1,128}$`; DeepSeek rejects a dotted name outright with `Invalid 'tools[0].function.name'`. So the names are serialised on the way out (`fs.read` becomes `fs_read`) and translated back on the way in, at the boundary, in `packages/core/src/tool-names.ts`, before the SDK matches a returned call to a tool.

Three rules make that safe rather than clever:

- **One serialisation for everyone**, not a per-provider table. It is the same characters every provider accepts, and 64 characters covers the shortest documented ceiling.
- **A name that comes back and was not sent is refused**, never mapped by string surgery. Guessing would mean running a tool the model did not ask for.
- **A collision is refused before anything is sent.** Two tools that would serialise to the same name cannot be told apart in a reply, so that is an error at the tool set, not a coin toss at the call.

The stub provider is not wrapped: it never leaves the process and its script names tools internally.

### A custom baseURL is an egress path, not a hole

A custom provider points at a host of the user's choosing, which is exactly what an allowlist is for and exactly what an injection would like to create. So the host is allowed deliberately:

- The allowlist is **derived from the roles at startup** (`egressHosts` in `@eva/config`): every provider a role or a fallback names contributes its host, and nothing else does. A provider that is configured but used by no role is not reachable.
- The list is computed from a file a human edits. A model cannot add a provider, and a web page cannot either.
- There is no bypass. A custom provider does not get an exemption from the guarded fetch wrapper; it gets one hostname in the list, with the same scheme and post-resolution IP checks as everything else.
- `eva status` prints the resulting host list, so the egress surface is one command away.

Rules that keep this honest:

- Model IDs live in config only. No model string is hardcoded in `core`.
- `fallback` is tried in order on a provider error, a rate limit or a timeout, and the run records which model actually answered.
- Token usage per step is recorded with the SDK's usage helpers, so cost per run is a query, not a guess.
- Roles, not models, are what the rest of the code asks for: `roles.chat`, `roles.summary`. Adding a provider never touches the agent loop.

## The agent loop

`streamText` with a bounded tool loop:

```ts
const result = streamText({
  model: resolveModel("chat"),
  system: buildSystemPrompt({ memory, policy, device }),
  messages,
  tools: hostTools,            // every tool is a thin client for the runner
  stopWhen: isStepCount(12),   // a hard ceiling on steps per run
  onStepFinish: (step) => record(step),
});
```

Tools are declared once, in `packages/tools`, and executed in the runner. In `core` each tool's `execute` is a stub that opens a job, waits for the result or an approval, and returns it:

```ts
const readFile = tool({
  description: "Read a UTF-8 text file inside the workspace root.",
  inputSchema: z.object({ path: z.string(), maxBytes: z.number().int().max(200_000).default(50_000) }),
  execute: async (input, { toolCallId }) => runner.call("fs.read", input, { toolCallId }),
});
```

**The second tool source is MCP.** Account tools (Gmail, Calendar, Drive, Docs, Sheets, Notion) are not written by hand: `createMCPClient` from `@ai-sdk/mcp` connects to each provider's hosted MCP server, converts its tools into AI SDK tools, and they go into the same `tools` object with a namespace prefix (`gmail.search_threads`). The loop does not care where a tool comes from. The policy engine does, because the tier table is keyed by server and tool.

Two facts about the transport, from the verification pass: the SDK advertises both `http` (Streamable HTTP) and `sse`, but Notion has deprecated `/sse` and Slack never offered it, so **eva configures `http` only and `sse` is not a fallback**. And Google's MCP servers are **stateless**: there is no `initialize` session to hold, metadata comes from `server/discover`, and `clientCapabilities` has to ride in `params._meta` on every `tools/list` and `tools/call`. Details in [07-integrations.md](07-integrations.md).

Why the split: the model process must never be the process with a shell. `core` can crash, be prompt-injected, or run a model that hallucinates a tool name, and the worst outcome is a rejected job, not a command.

## Sub-agents

"eva, run an agent to get the weather" is one tool call from eva's point of view, and a separate agent with its own context on the other side. The orchestrator keeps the conversation; the child does one job and comes back with a result.

**Shape.**

- `agent.spawn` is a tool in `packages/tools` like `fs.read`: medium tier, because it spends tokens. Input is `{ job: string, role?: string, tools?: string[], maxSteps?: number }`. It takes a job, never a model.
- The runner executes it by starting a child run: its own conversation row (channel `subagent`), its own system prompt built from the job, a narrowed tool set, its own step ceiling, `runs.parent_run_id` set, and `runs.role` set from config.
- The child is an ordinary `ask()` call with a role and a parent run id, so fallback, approvals, the redactor and the audit trail are the same code, not a second loop.
- A child never sees the parent's messages. Its prompt is the job, its tool descriptions and whatever facts the parent put in the job. If the parent wants the child to know something, it says so in the job.

**The result contract.** A child returns an object, not a transcript:

```ts
type SubAgentResult = {
  summary: string;      // what the parent reads, capped at subagents.maxResultChars
  files: string[];      // workspace paths, when the output did not fit the cap
  toolCalls: number;    // how much work it did, for the parent's judgement
  tokens: { in: number; out: number };
  costUsd: number;
  stoppedBy: "model" | "steps" | "budget" | "denied";
};
```

- The summary is capped at 2,000 characters by default. Over the cap the child writes the full result to `~/.eva/subagents/<runId>.md` and the summary says where. A 200 KB page scrape never becomes 200 KB of parent context.
- The child's transcript stays in SQLite, linked by `parent_run_id`: readable later by a human, never injected into the parent.
- The summary enters the parent's prompt in the same untrusted frame as a tool result, because a child that read a hostile page is a child that can repeat it.

**Where the model comes from.** The parent names a role and never a model. `subagents.workerRole` is the default; `subagents.escalatedRoles` is the complete list of other roles a child may be given, empty by default. `roles` maps a role to a model chain, and `subagents.prices` maps `provider/model` to dollars per million tokens. Consequences worth saying out loud: a cheap worker cannot promote itself, the parent cannot promote it either unless config allows it, and a child cannot pick a provider, so it cannot reach a host the egress allowlist does not already contain.

**Caps that refuse rather than warn.**

| Cap | Default | What happens when it is hit |
| --- | --- | --- |
| `maxDepth` | 1 | At the last allowed depth `agent.spawn` is not in the child's tool set at all, so there is nothing to talk past |
| `maxConcurrent` | 3 | A fourth spawn returns an error to the parent naming the cap |
| `maxPerJob` | 6 | Same, counted per top-level job |
| `jobSpendCeilingUsd` | 0.50 | A child is refused when the remaining budget is below a floor; a running child is stopped at the ceiling and returns its partial result with `stoppedBy: "budget"` |
| `daySpendCeilingUsd` | 5 | Every spawn is refused once the day's recorded spend passes it |
| `maxResultChars` | 2000 | The result goes to a file and the summary carries the path |

Every refusal is a row in the audit log with the cap named, so "why did it not do the thing" has an answer that is not a guess.

**Recursion and cycles.** Depth is bounded by construction: the spawn tool is removed from a child's tool set at `maxDepth` rather than left in place behind a check. A cycle needs a child that can spawn, so cycles are impossible for the same reason. Depth alone would still allow a child to re-ask the same question forever inside its own run, so a job also carries a lineage hash: if the same job text with the same role appears twice in one lineage, the second spawn is refused.

**Attribution.** `agent.spawn` is a `tool_calls` row on the parent run, and the child's tool calls are `tool_calls` rows on the child run. Token counts and the model that answered live on the child run; the parent's spawn row carries the child's run id in its output. `eva runs` prints the chain with role and model per row, so cost per job is a query.

Built 10 December 2026: the `agent.spawn` tool with its executor in the runner, the child run (`role`, `parent_run_id`, `job_id`, `job_hash`, `stopped_by`, `cost_usd`), the caps as refusals that land in the audit trail, the step-boundary budget stop, the result contract with its file fallback, and `eva runs` printing the chain. The one thing the design above says that the build does slightly differently: the depth cap is enforced twice, by leaving `agent.spawn` out of a child's tool set at the last depth and by refusing a call that reaches the handler anyway, so a forced call is a refusal row rather than a crash.

## Tools and skills are two layers

**Tools are code.** `fs.read`, `shell.exec`, `web.fetch`, `screen.capture`, `memory.search`, and every MCP tool. Each has an input schema, an executor in the runner, and a row in the tier table. A tool is the only thing in this system that can change anything.

**Skills are text.** A procedure written down: how a release gets cut, the checklist for a PDF invoice, how to drive Hyprland without breaking a window layout. A skill is loaded when a task matches and injected into the prompt as guidance. It carries no permissions, because it cannot act.

Why the split earns its keep:

- **Capability grows without retraining.** A new tool is a schema plus an executor. A new skill is a file. Neither means rewriting the system prompt or changing models.
- **What the agent was told is inspectable.** A skill is a document he can read, diff, delete and rewrite. A behaviour baked into a prompt string is none of those things.
- **The permission boundary stays in one place.** Skills never appear in the tier table, so nobody has to reason about whether a paragraph of prose was allowed to do something. A skill that says "run the migration" is advice; the `shell.exec` it leads to still needs its card.
- **The asymmetry is deliberate.** The agent can write a skill, because that is a memory write. It cannot add a tool, because that is a code change and a new row in the policy.

Where skills live is still open: a folder in the repo, or rows in SQLite so they can be edited from the phone. A skill may carry a hint such as "this needs `shell.exec` at ask", and the hint is advice to the model, never policy.

## Wakes: the agent's own clock

Two capabilities decide whether this is an agent or a chat window with hands: it remembers across runs, and it can schedule its own future work. Memory is M3 and described below. The clock is the same table.

A wake is a row with three kinds:

- **at a time**: "remind me at 18:30".
- **on an event**: a message from a person, a calendar change, a file appearing. The app already does this for inbound messages; the difference is the agent creating one for itself.
- **on a condition checked on a cadence**: "check the build every 20 minutes and tell me when it goes red". The condition is text the model wrote; the runner evaluates it on the schedule.

The runner owns execution, not the model. A wake fires as an ordinary run with its own prompt and a fresh context, so a fired wake cannot inherit a stale instruction from the chat that created it. A wake that comes due while the laptop is asleep is delivered late with the delay stated, never silently dropped, and whether missed fires are replayed or collapsed is [open question 24](04-open-questions.md).

Why this is not a shell timer: `sleep 3600 && ...` dies with the process, is invisible in the UI, cannot be cancelled from the phone, and leaves nothing in the audit log.

## The protocol

Versioned zod messages, one file, shared by runner, relay and channels. `protocol: 1` in every handshake so a stale runner is refused instead of half-working.

```ts
// runner -> relay
{ type: "hello", deviceId, protocol: 1, os: "win32" | "darwin" | "linux", capabilities: string[] }

// relay -> runner (a tool call the model wants)
{ type: "job", jobId, runId, toolCallId, tool: "fs.read", input: {...}, deadlineMs: 30_000 }

// runner -> relay
{ type: "job.result", jobId, ok: true, output: {...}, durationMs: 41 }
{ type: "job.result", jobId, ok: false, error: "path escapes workspace root" }

// approval traffic, both directions
{ type: "approval.request", jobId, tool, input, risk: "medium", reason: "writes outside notes/" }
{ type: "approval.decision", jobId, approved: false, by: "telegram:+212..." }

// liveness
{ type: "ping" } / { type: "pong" } every 20s, socket dropped after 3 misses
```

Invariants:

- One job, one result. A job that exceeds its deadline returns `ok: false` with `error: "timeout"`, and the child process is killed.
- The relay routes by `deviceId` and keeps a queue with a 10 minute TTL for a sleeping laptop. It stores no message content after delivery.
- Approval decisions carry the approver. "Approved from the phone" and "approved at the keyboard" are different records.

## Storage (SQLite on the laptop)

```
conversations(id, channel, title, created_at, last_message_at)
messages(id, conversation_id, role, content, model, tokens_in, tokens_out, created_at)
runs(id, conversation_id, started_at, ended_at, status, model, steps, cost_usd)
tool_calls(id, run_id, tool, input_json, output_json, status, duration_ms, approved_by)
approvals(id, tool_call_id, requested_at, decided_at, decision, by)
facts(id, subject, body, source, created_at)         -- durable things worth remembering
wakes(id, kind, at, condition, prompt, conversation_id, created_by, fired_at, outcome)
facts_fts                                            -- FTS5 over facts
summaries(conversation_id, up_to_message_id, body)   -- rolling summary, one per N turns
```

- The database is the audit log. Anything that happened shows up as a `tool_call` row, and every wake shows up as a `wakes` row with the run it produced.
- Long conversations are compacted: every N turns, `roles.summary` rewrites a rolling summary and older turns are only kept raw on disk, not sent to the model.
- Retrieval for the system prompt: last few turns verbatim, the rolling summary, and the top-k facts for the current message (FTS5 first; embeddings later if keyword search is not enough).

## The local page and the state stream

The main local page is one HTML page served by the runner on 127.0.0.1, and it holds no state of its own. It renders what the runner tells it: the orb, the transcript, the pending card.

- **One socket for events.** The page opens a session-authenticated WebSocket on load and receives `ui.state` events: `{ seq, state, runId, detail? }`, where `state` is one of `offline | idle | listening | thinking | acting | waiting_approval | speaking | error`. The reducer takes the highest `seq` and ignores the rest.
- **The state machine is the runner's.** States are emitted at the same points that write `runs`, `tool_calls` and `approvals` rows, so the orb cannot show one thing while the audit log shows another.
- **Silence is `offline`.** A missed heartbeat (2 s) moves the page to `offline` rather than leaving the last state on screen. A calm face while the runner is gone is the one lie this page must never tell.
- **A snapshot on connect.** The first message on the socket is the full current state plus any pending card, so a reload in the middle of an approval comes back to the same card and the same state.
- **Two routes, two contracts.** `/` is the main page: orb, chat, cards. `/admin` is the keyring writer with no approval routes. Both check Host, Origin, the session token and JSON on writes; neither trusts the other's state.

Voice in and out, the states and the fallbacks are in [05-presence.md](05-presence.md).

## The admin dashboard

One page, served by the runner on loopback, whose job is to write secrets into the OS keyring and to say which ones are set. It is the only place in the product where a key is typed rather than read from an environment variable, so it is also the one place where a mistake hands away every account at once.

**What it is.** A form per secret (provider key, GitHub token, integration client secret), a list of what is set, and nothing else. No approvals, no chat, no logs, no model picker.

**Where it lives.** Built ahead of the milestones on 10 December 2026, because a key has to go in somewhere before a model can answer: `packages/secrets` with two backends (the OS keyring through `secret-tool`, and an encrypted file as the floor), the CLI (`eva secret set`, `eva secret list`, `eva secret rm`, `eva secrets` for the change log), and the page (`eva ui`). The OAuth provider at M2.5 reuses the same store and the same item naming. What is not proven yet: the keyring backend, because the build machine has no Secret Service running, so only the file backend is exercised by the tests.

**What a request has to prove.** The runner binds `127.0.0.1` with no option to widen it, and every write has to pass all of these or it is refused with an empty 403:

- **Host header** is `127.0.0.1:PORT` or `localhost:PORT` with the exact port. A rebound DNS name fails here.
- **Origin header** equals the page's own origin. A missing Origin on a write is refused, not assumed same-origin.
- **A per-session token** minted at runner start, printed once by `eva ui` as a one-time URL, held in memory and sent as an `x-eva-session` header. Not a cookie, so a cross-site form post cannot carry it.
- **`content-type: application/json`** on writes, which a plain HTML form cannot set cross-origin, so the preflight either fails or the request does.
- **`sec-fetch-site: same-origin`** when the browser sends it.
- **No CORS headers at all.** A page from another origin cannot read a response, and there is nothing to read anyway.
- Writes are `POST` only; the read path is a `GET` that returns names and booleans.

**What comes back.** `{ name, set: true }`. Never a value, not masked, not a prefix, not a length. The page shows `set` or `not set`, which is all a human needs to know, and a value that is never rendered cannot be lifted out of the DOM by a script that got in.

**How it is audited.** A secret write is a tool call (`secrets.write`, high tier) like any other, so it lands in `tool_calls` and `approvals` through the same path, plus a `secrets` row: name, action, surface (`cli` or `ui`), who, when. Never the value. The dashboard's session is the approver when he is at the keyboard; there is no remote approval path.

**What it is not.** Not a remote admin panel. Not reachable through the relay, which never proxies to it and shares no token with it. Not a place where approvals can be granted: the page has no approval routes at all, because a browser page is the easiest thing in the world to draw a convincing fake approval card into, and approvals stay on the phone and in the CLI.

## Deployment

| Piece | Where | Notes |
| --- | --- | --- |
| relay + Telegram webhook | one small always-on host (Fly.io class), or Supabase Realtime if I want zero servers | WebSockets do not survive serverless request limits. Same Bun codebase, `bun build --compile` container |
| web dashboard | Vercel | talks to the relay, holds no state of its own |
| runner | my laptop (CachyOS) | systemd user unit, `bun build --compile` binary, local UI on 127.0.0.1 |
| model traffic | laptop to provider | never through the relay |
| provider MCP servers | provider-hosted | tokens stay in the laptop keyring, requests go laptop to provider, never through the relay |

## Deliberate simplifications for v1

- One device. Pairing supports more later; the schema already has `deviceId`.
- No end-to-end encryption between runner and relay. TLS plus a short-lived device token, with E2E on the roadmap. This is the biggest known compromise in v1 and it is called out in the security doc.
- No plugin API. Tools ship with the repo. Third-party tools are a later problem with their own permission model.
