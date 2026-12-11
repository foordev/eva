# eva - plan, version 0

Seven decisions. Each one is what we decided, why in one line, and what is still open. The reasoning, the measurements and the tradeoffs live in `reference/`, and this file is the front door to them.

## Current state

This block is the single source of truth for status. The milestone docs describe what each milestone meant; this says what is in the repo today.

**Built**, with tests that run here (`bun test`, `bun run typecheck`): the skeleton, config and model layer (M0); the tool loop, the tier table, the approval cards and the CLI (M1); the sandbox tool (M1.5); sub-agents, with every cap a refusal rather than a warning (M1.6); the keyring, `eva secret` and the loopback dashboard that writes keys (M2.5); memory, the prompt assembler, facts and wakes (M3); and on the page, the state stream, the presence, the approval cards, stop, voice behind config, and the model-per-role switcher with its dashboard control (M4, partly).

**Still open:** the relay and the phone channel (M2), desktop control (M4.5), hardening (M5), the voice quality measurement, and the orb's frame cost on the laptop GPU. One gap no test in this repo can close: no run has used a real provider key on this machine, so the rows in [VERIFICATION.md](VERIFICATION.md) that need a real model are still unproven, and they say so.

Row-by-row truth, with a verdict and a primary source for each load-bearing claim: [VERIFICATION.md](VERIFICATION.md). Agreed 10 December 2026, status rewritten 11 December 2026.

## 1. Reach

**Decided:** the laptop dials out to a small relay over an authenticated WebSocket. Nothing dials in. No ports opened, no dynamic DNS.

**Why:** the machine sits behind a home router and an ISP I do not control, and outbound-only removes NAT, port forwarding and most of the attack surface in one decision.

**Still open:** where the relay lives (my own small host, versus hosted WebSockets). The queue that holds a message while the laptop sleeps is set to 10 minutes and has not been tested against a real nap.

Reference: [01-architecture](reference/01-architecture.md), [06-linux-runner](reference/06-linux-runner.md)

## 2. Channel

**Decided:** Telegram first, and a local page on 127.0.0.1 second. No mobile app.

**Why:** a bot token and inline buttons put approvals on my phone this week, and a native app is a month of work that does not make the agent smarter.

**Also decided: the one page that writes secrets is loopback only.** The local page carries an admin view for pasting provider keys, GitHub tokens and integration secrets, and it is a write-only front end for the OS keyring: a value goes in and never comes back, not even masked. Loopback bind with no way to widen it, Host, Origin and a per-session token checked on every write, no CORS headers, no third-party scripts, and the same operations on the CLI so the browser is optional. It grants no approvals, and the relay has no route to it. Built 10 and 11 December 2026: the page (M4, see Current state) and the keyring writer with `eva secret` (M2.5).

**Settled since:** the page ships as a full chat, not read-only, and it carries no microphone control unless a recogniser is configured, so nothing in it can imply an open mic. **Still open:** whether WhatsApp is ever worth the Business API.

Reference: [00-plan](reference/00-plan.md), [01-architecture](reference/01-architecture.md)

## 3. Models

**Decided:** any provider through the AI SDK, named by a `provider/model` string in config, with a fallback chain per role and a monthly cap that stops the agent.

**Why:** models change monthly and the agent loop should not. One config line is the difference between being stuck on a vendor and swapping in an afternoon.

**Still open:** which providers get wired first, and the cap number. Whether the cap is a hard stop or a warning is settled: hard stop.

**Any provider, not just the listed ones.** The config registry takes a built-in name (anthropic, openai, stub) or one openai-compatible block: baseURL, an optional key reference, optional headers, an optional default model. Ollama, LM Studio, vLLM, DeepSeek, Together, OpenRouter and any gateway are that same block, so the long tail is one code path rather than a growing list, and a custom provider reaches the loop as the same model object the built-ins do: fallback, token accounting and the run row cannot tell them apart. Keys are `env:NAME` references and that is the only accepted form.

**A custom baseURL is an egress path, not a hole in the allowlist.** The model hosts are derived from the roles at startup, so a provider's host is allowed because a human wrote it in config, a provider no role names is not reachable, and a custom provider gets no exemption from the guarded fetch wrapper. `eva status` prints the resulting host list. Detail in [01-architecture](reference/01-architecture.md) and [02-security](reference/02-security.md).

**A model per role, never one global model.** `roles.chat` is eva's own reasoning, the orchestrator, and it keeps the strong model. `roles.worker` is what a sub-agent runs on, and it is cheap on purpose. A child asks for a role and never for a model: the mapping lives in config, so a cheap worker cannot promote itself, and the run row records the role and the model that actually answered. Built 11 December 2026: the choice is made in the dashboard and written to a roles override file, takes effect on the next run with no restart, is refused when the provider does not declare the model, and shows up in `eva status` (VERIFICATION rows F1 to F3).

**Tool names cross the provider boundary in a form every documented provider accepts.** The registry names tools with dots (`fs.read`), which OpenAI, Anthropic and DeepSeek all reject, so a name is translated to `fs__read` on the way out and back on the way in. That translation is its own inverse and is derived per call rather than remembered, because a name held in a map went stale across two runs sharing one model and produced a refusal naming a tool that was in the list it printed. Verified against OpenAI's own schema, Anthropic's docs and DeepSeek rejecting a dotted name live; **Gemini's function-name rule was not retrievable on 11 December 2026 and is not claimed** (VERIFICATION rows E1 and E2).

**Caveat from the verification pass:** the AI SDK lists Bun as a supported package manager, but it publishes no Bun support statement for the SDK itself and `vercel/ai` carries open Bun-specific bugs. "The SDK runs on Bun" is therefore a test eva has to pass at M0, not a vendor promise. The fallback is [open question 19](reference/04-open-questions.md).

Reference: [01-architecture](reference/01-architecture.md)

## 4. Approval

**Decided:** one tier table for every action. Reads run free. Shell, writes outside the workspace, anything sent as me, anything that spends, and anything that deletes wait for a card. The card shows the literal command or the exact message. Deny beats ask beats auto, and nothing the model says can raise its own tier.

**Why:** the model proposes and the policy engine decides, which is the only version of this I would leave running while I am out.

**Still open:** where the line sits for shell commands inside an allowlist, auto or ask. Nothing in the system can spend money yet, so "spending waits for a card" is a rule waiting for its first payment tool. And whether a container job should count as auto at the keyboard, which is what `medium` means today for `sandbox.exec`.

**A sub-agent is a tool call, and eva keeps the policy.** "Run an agent to get the weather" is `agent.spawn` from eva's point of view: the child gets a fresh context, a narrowed tool set and the same tier table, and it can never approve anything. Cards surface from eva to me, never from a child, and a child cannot spawn at the default depth. Caps on children, depth and spend refuse rather than warn. Built 10 December 2026: the tool, the child run, the caps, the budget stop and the result cap are in the repo with tests. Design in [01-architecture](reference/01-architecture.md#sub-agents) and [02-security](reference/02-security.md#sub-agents-eva-holds-the-policy), milestone M1.6.

**Improving itself is a proposal, never a patch that lands.** eva may write a proposal and the test run that shows it works, and it may ask for it. It cannot apply one, and it cannot write the files that decide what it may do: the tier table, the config's approval block, the secrets store and the sub-agent caps are refused by the policy engine whatever anyone approves. That is structural rather than a promise, because the rules are code read at startup, approvals are decided in the runner, and a child cannot approve anything. What the boundary does not cover is in [08-memory-and-self-improvement](reference/08-memory-and-self-improvement.md).

**Tools and skills are different layers.** A tool is code: a schema, an executor in the runner, and a row in the tier table, and it is the only thing in the system that can change anything. A skill is a written procedure, loaded when a task matches and injected as guidance. A skill carries no permissions because it cannot act, so capability grows without retraining a model or rewriting the system prompt, and every procedure the agent was given stays a document he can read, diff and delete. Detail in [01-architecture](reference/01-architecture.md).

Reference: [02-security](reference/02-security.md)

## 5. Integrations

**Decided:** MCP, not a client per provider. A registry of provider-hosted servers, credentials in the OS keyring through libsecret, and the same tier table as everything else. Google Workspace first, on a personal-mode OAuth client that needs no app verification. Notion second. Slack out until I use it.

**Why:** every provider now ships a server, so the work moves from writing clients to wiring auth and approvals, which is where the risk actually is.

**Still open:** whether eva may ever send as me without a card, and whether third-party MCP servers are allowed at all. Both defaults are no.

**Corrected by the verification pass:** the auth work is bigger than "register and go". Google has no dynamic client registration, so eva needs a static OAuth client id and secret from my own Cloud project; Google's MCP servers are stateless, so the client speaks `server/discover` rather than a normal `initialize` handshake; and Google answers tool listings before OAuth finishes, so "connected" and "authenticated" are two separate states. Detail in [07-integrations](reference/07-integrations.md).

Reference: [07-integrations](reference/07-integrations.md)

## 6. Memory, and the clock

**Decided:** local SQLite on the laptop. Recent turns verbatim, a rolling summary per conversation, a facts table with keyword search to start. Nothing about me leaves the machine except what a model call needs.

**Decided too: the agent keeps its own time.** It can schedule its own future work, as a wake that fires at a time, on an event, or on a condition it checks on a cadence, and the runner owns execution. Wakes live in the same database as memory, so they survive a restart and show up in the audit log.

**Why:** those two capabilities are the difference between an agent and a chat window with hands. Remembering across runs is what makes the second conversation better than the first, and a wake is how "remind me at seven" or "tell me when the build goes red" works without me sitting in the conversation holding it open. `sleep 3600 && ...` in a shell is not that: it dies with the process, cannot be cancelled from the phone, and leaves no trace.

**Decided too: it writes as it goes, never at the end.** A shutdown hook is not a plan, because a lid close, a dead battery or a kill gives no clean moment to run one. Every message, tool call and run state is a committed row the moment it happens, the caps are queries rather than counters in memory, and a run left open by a dead process is closed by a sweep at the next start instead of sitting there claiming to be running. What that does not buy: the last writes in flight, and nothing here is a backup.

**And what it learns about me is a growing file, not a side effect.** A `facts` table with full-text search, rendered after every write into `~/.eva/knowledge/` so it is something I can read, diff and delete, and retrieved into the prompt by relevance rather than injected whole. "Forget that" is a delete. Design and its limits: [08-memory-and-self-improvement](reference/08-memory-and-self-improvement.md).

**Built, on 10 December 2026 (M3).** The prompt assembler (recent turns verbatim, a rolling summary, facts by relevance, under a character ceiling), the `facts` table with FTS5 and the rendered knowledge files, `memory.remember` / `memory.forget` / `memory.search`, the `wakes` table with `wake.create` / `wake.list` / `wake.cancel`, and the runner's clock (`eva wakes`, `eva wakes run`, `eva daemon`). What each of the M3 acceptance lines can and cannot claim yet is in [VERIFICATION.md](VERIFICATION.md) rows B13 to B20; the summary text itself has only been produced by the stub model so far.

**Still open:** when embeddings earn their keep, whether memory ever syncs to a second machine, and what a wake should do when the laptop was asleep for a week rather than an hour ([open question 24](reference/04-open-questions.md)). Cancelling a wake from the phone needs M2, and today it is the terminal.

Reference: [01-architecture](reference/01-architecture.md), [03-roadmap](reference/03-roadmap.md)

## 7. On the laptop

**Decided:** the runner is a systemd user unit, and the interface is the DMS launcher entry plus the local page it opens. No Electron, no separate tray app.

**Why:** Bun everywhere and no second runtime, and on Hyprland the shell already owns the launcher, notifications and lock screen, so eva borrows them instead of rebuilding them.

**Voice: recognition stays on the laptop, and the phone is a separate decision.** Speech in is local (whisper.cpp), not as a default but as a rule: a hosted recogniser receives a recording of the room and the local path exists, so it is refused rather than offered as a fallback. Speech out runs through a `roles.voice` entry, local (Piper) by default, with a hosted voice allowed because it carries words rather than a recording. Whether Darija works well enough locally is measured on his machine, not assumed. Detail in [09-voice](reference/09-voice.md).

**The orb shows state, it does not decorate.** Eight states fed by the runner over one event stream: offline, idle, listening, thinking, acting, waiting_approval, speaking, error. Waiting for approval is one of them on purpose, so I cannot be looking at a calm face while the agent is blocked on a question, and a missed heartbeat goes to offline rather than leaving the last state on screen. Voice in is push to talk (no always-on mic, no wake word), voice out runs through a TTS role in config, and barge-in is the same key. The page carries the approval cards, and a card is only approvable with the id and hash the runner minted for it. Detail in [05-presence](reference/05-presence.md).

**The visual language, decided 10 December 2026** from a build reel he sent: full-bleed dark HUD on a faint grid, the presence centred and changing form per state rather than only colour, edge rails for runs and cards, small wide-tracked labels, violet primary with cyan secondary and amber kept for `waiting_approval` alone. Not adopted: the humanoid hologram as the default, the glass-shatter transition, and mirroring the presence onto the phone, each for a reason written down in [05-presence](reference/05-presence.md).

**Still open:** whether eva ever becomes a real DMS widget, and how much of the orb's ring is worth building by hand versus a shader.

**Sandbox, decided 10 December 2026:** the container is a tool eva calls, not the boundary eva runs inside. Desktop tools stay on the host, because a container has no Wayland socket and no `hyprctl`. Code work (run, build, test, install) goes into one rootless container per project, with the project folder as the only mount, read-only by default plus a separate writable scratch directory. Rootless podman or rootless Docker, never a root socket mounted in. The honest limit: the container protects everything that is not mounted, and anything mounted read-write is deletable from inside, so the mount list is the real permission and it goes on the approval card. Detail in [02-security](reference/02-security.md), [06-linux-runner](reference/06-linux-runner.md) and M1.5 in [03-roadmap](reference/03-roadmap.md).

Reference: [06-linux-runner](reference/06-linux-runner.md), [05-presence](reference/05-presence.md)

## Not covered by these seven

- **Voice and the orb.** Built and behind config: voice is off in the shipped setting, so the page offers no microphone control until a recogniser exists. The Darija measurement and the orb's frame cost are still unmeasured, and [05-presence](reference/05-presence.md) is the design.
- **Screen and pointer control on Hyprland.** Designed with a full support matrix in [06-linux-runner](reference/06-linux-runner.md), scheduled at M4.5.
- **Build order and acceptance tests.** [03-roadmap](reference/03-roadmap.md).
- **Hardening.** Per-command sandbox, end to end encryption to the relay, budget enforcement. M5.
- **Memory, persistence and the leash on self-improvement.** [08-memory-and-self-improvement](reference/08-memory-and-self-improvement.md).
- **Every open decision, with my default for each.** [04-open-questions](reference/04-open-questions.md).
- **Whether these claims actually hold.** One row per load-bearing claim, with a verdict and a primary source, and a log of every doc edit a verdict forced: [VERIFICATION.md](VERIFICATION.md).

## Where these seven disagree with the deep docs

Kept visible rather than smoothed over:

- [04-open-questions](reference/04-open-questions.md) question 3 still says the web page arrives "in M2.5", which is where the roadmap now puts integrations. The question itself is answered by the build rather than by a date: the page exists, it is a full chat on loopback, and what is left of M4 is the voice measurement and the orb's frame cost, not the page arriving.
- Section 4 says anything that spends waits for a card. No payment or purchase tool exists in the plan yet, so nothing can spend today.
- [00-plan](reference/00-plan.md) still calls the first milestone set "v1" while the roadmap runs M0 through M5 plus M2.5 and M4.5. "v1" now means M0 to M3, and it is worth renaming once the plan stops moving.
