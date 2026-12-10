# The plan

## What eva is

One agent, one identity, reachable from wherever I am, that can actually use my laptop.

It is not a chatbot with a plugin folder. The point is the loop: I say something from my phone, the model decides it needs to look at a file or run a command, the machine does it, and I get the answer with the actions it took listed underneath.

## Why build it

- Cloud assistants cannot touch my files. Local assistants are tied to one vendor's model and one UI.
- I want the memory and the transcripts on my own disk, readable and exportable, not in someone's database.
- I want to pick the model per job: a cheap fast one for routing and summaries, a strong one for code, a local one when the connection is bad.
- The interesting part is the permission model. Building it myself means I decide what "safe enough" means, and I can see every call.

## What it should feel like

The reference that started this is a 10 second teaser for a personal assistant called Kalmax: a glowing orb, the word "Coming soon", and one spoken line, "I'm here, Ruben." That clip sells presence, not capability, and it is a promise rather than a product.

eva takes the presence and pays off the promise: a named thing that greets me by name and answers out loud, with real hands on the real machine, memory across restarts, and an approval gate before anything destructive. The full reading of the reference is in [05-presence.md](05-presence.md). Presence is M4, not v1: capability first, character once the loop actually works.

## The machine and the stack

- **Laptop:** CachyOS, Arch family. The desktop is Hyprland (wlroots-based) with DankMaterialShell on top, Wayland only: Hyprland has no X11 session, so anything that assumes `xdotool` is out.
- **Runtime:** Bun for everything. `bun install`, `bun.lock`, Bun workspaces, `bun test`, `bun build --compile` for a single-file runner binary. Bun has a native PTY (`Bun.Terminal`, since v1.3.5), so there is no `node-pty` and no Node shim anywhere. The AI SDK lists Bun as a supported package manager but makes no Bun support statement for the SDK itself, so the SDK's Bun path is a test at M0, not a vendor promise: rows 3 and 6 in [VERIFICATION.md](../VERIFICATION.md), and [open question 19](04-open-questions.md) for the fallback.
- **Service model:** the runner is a systemd user unit (`eva-runner.service`), not a desktop app with a window. That is the Linux answer to "takes control of my laptop when I run it": I start it, or it starts at login, and it is a service with a log, a restart policy and a kill switch.
- **What that costs:** synthetic input on Wayland is usually the hard part. On Hyprland the compositor itself speaks the virtual pointer and virtual keyboard protocols, so it stops being a privilege problem and becomes a coordinate problem, which is where the plan spends its detail. See [06-linux-runner.md](06-linux-runner.md).

## v1 scope

By the end of v1, from a Telegram message on my phone, I can:

1. Ask a question and get a streamed answer from whichever model the config points at.
2. Ask about the laptop ("what is in ~/projects, which repos have uncommitted changes") and get a real answer from the filesystem.
3. Ask for a small task ("create notes/2026-12-19.md with these bullets") and have it write the file, after I approve it on my phone.
4. Read back what happened: every tool call, its arguments, its output, and whether I approved, denied, or it ran on the allowlist.
5. Ask about my own accounts ("what is unread", "what is on my calendar tomorrow", "what is in that Notion page") and get real answers, with anything that sends as me waiting for an approval on the phone.

That is the whole of v1. Everything else is a later milestone.

## Non-goals for v1

- No autonomous long-running goals. One message, one run, bounded steps.
- No multi-user, no accounts besides mine, no sharing.
- No native mobile app. Telegram first, a small web page second.
- No vision-driven desktop control (looking at the screen and clicking). Screenshots are for the model to read and for me to check, not to drive the mouse.
- No always-listening wake word. Push to talk at most.
- No fine-tuning, no local model training.

## The six moving parts

| Part | Runs where | Job |
| --- | --- | --- |
| **core** | laptop | Holds the conversation, calls the model, runs the tool loop, enforces policy |
| **runner** | laptop | The only thing with real machine access. Executes approved tool calls, streams results back |
| **relay** | small hosted service | A pipe between my phone and the laptop. Outbound-only from the laptop, so no ports, no NAT problems. Keeps no history |
| **channels** | hosted | Telegram bot, web page. Turns my messages into relay traffic and answers back |
| **memory** | laptop | SQLite: conversations, runs, tool calls, approvals, facts, wakes. Search plus optional embeddings. It also keeps the agent's own clock, so a reminder or a "check this every 20 minutes" survives a restart |
| **integrations** | laptop, talking to provider-hosted MCP servers | Account access: Gmail, Calendar, Drive, Docs, Sheets, Notion. Tokens in the OS keyring, calls through the same policy engine |

The important split: **the model calls happen on the laptop, not on the server.** Keys never leave the machine, the relay never sees a prompt, and the hosted side stays cheap and dumb. The cost is that the laptop has to be awake. That is an acceptable v1 trade, and the relay can queue for a few minutes and tell me when the machine is asleep.

## Why this build order

1. **Model layer and chat loop, no tools.** Proves streaming, provider switching and fallback before anything can break something real.
2. **Tools and the approval policy, still on the command line.** The permission model lands before the network does. If it went the other way, the first version would be a remote shell on my laptop with a policy bolted on afterwards.
3. **Runner, relay, pairing.** Proves reach, with the policy already in the path.
4. **Memory.** Makes it stop asking the same question twice.
5. **Voice, polish, hardening.** Last, because it is the part that is fun and the part that matters least.

## What "good" looks like at the end of v1

- I can leave the laptop closed on the desk, message from the phone, and get an answer about what is on it.
- A destructive command is impossible without a card on my phone that shows the exact command.
- Every run is reconstructable afterwards from the database.
- Swapping from one provider to another is an edit to one config file, not a code change.

## Effort and cost, roughly

- M0 to M2 is the bulk of the work. If I give it evenings, that is a few weeks, not a weekend.
- Token spend is dominated by long tool loops. Routing, summaries and embeddings go to a cheap model; only the main loop uses the strong one. A daily-use personal agent should sit in the low single-digit dollars per month at my volume, more on heavy coding days.
- Hosting: the relay and the Telegram webhook fit in the free or cheapest tier of any small host. The laptop does the expensive part.
- Integrations (M2.5, [07-integrations.md](07-integrations.md)) add roughly 40% on top of M0 to M3, almost all of it auth plumbing and approval wiring rather than tool code. They push presence and voice later by about that much.

## Next step

Answer the open questions in [04-open-questions.md](04-open-questions.md). Six of the seven change the code, so they come before scaffolding, not after.
