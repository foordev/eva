# eva

A personal AI agent that runs on my laptop, with real access to the machine, tools that are tiered by risk, and an approval card before anything happens as me.

Most personal agents are a chat box with a tool list bolted on. eva is built around three things I could not find together anywhere:

- **An approval gate the model cannot talk its way past.** The model proposes and a policy engine decides. Deny beats ask beats auto, nothing the model says can raise its own permissions, and the files that define those rules cannot be written by a tool at all.
- **Memory and a clock.** Facts in SQLite with a readable copy on disk you can diff and delete, a rolling summary so a long conversation costs about what a short one does, and wakes that fire on their own through the same path as anything I type.
- **A local page that shows the truth.** A state-driven presence, where `waiting_approval` is one of the states, so it cannot sit there looking calm while it is blocked on a question. The page can show an approval and can never give one.

Everything runs on the laptop, and nothing needs the laptop to be reachable from the internet. Keys live in the OS keyring, and the test suite runs with no key and no network.

Status: **backbone built**. M0 (skeleton, config, model layer), M1 (tool loop, approval tiers, CLI), M1.5 (the sandbox tool), M1.6 (sub-agents, with caps that refuse), M2.5 (the keyring, `eva secret`, and the loopback dashboard that writes keys), M3 (memory and the clock: facts, a rolling summary, wakes that fire on their own) and M4's first half (the local page: the orb, the state stream, the approval cards, the conversation, voice in and out behind config, and the model-per-role switcher) are in the repo with passing tests. What is proven and what is only built is in [VERIFICATION.md](VERIFICATION.md), and the single source of truth for status is the Current state block in [PLAN.md](PLAN.md). Still open: M2 (the relay and the phone), M4.5 (desktop control), M5 (hardening), the voice quality measurement, and any run on a real provider key, which no test here can stand in for.

## Start here

**On a new machine:** [QUICKSTART.md](QUICKSTART.md) is the copy-paste path for CachyOS: packages, clone, the page, a key, and the four failures worth knowing about.

**[PLAN.md](PLAN.md)** - the seven decisions, one page: reach, channel, models, approval, integrations, memory, and what runs on the laptop.

Everything below is the working out behind those seven.

## Run it

Bun 1.4 or newer is the only prerequisite. Node is not installed, not required
and not used.

```
bun install
bun run build:ui         # the page's bundles; bun install already runs this, and eva page rebuilds them when stale
bun test                 # 200 tests: policy, PTY, database, loop, providers, secrets, sub-agents, memory, wakes, dashboard, CLI. No keys, no network.
bun run typecheck

bun run chat "list files"                 # one shot
bun run chat                              # a small REPL
bun run apps/runner/src/index.ts tools    # the registry with its tiers
bun run apps/runner/src/index.ts status   # config, workspace, runtime
bun run apps/runner/src/index.ts runs     # the audit trail, with children indented under their parent
bun run apps/runner/src/index.ts ui       # the local dashboard for pasting keys, 127.0.0.1
bun run apps/runner/src/index.ts secret list
bun run apps/runner/src/index.ts secrets  # who set which secret, and from where
bun run apps/runner/src/index.ts page     # the local page on 127.0.0.1: the orb, the cards, the conversation
bun run apps/runner/src/index.ts wakes    # the wakes still pending, and when they fire next
bun run apps/runner/src/index.ts wakes run   # fire whatever is due now, once, and exit
bun run apps/runner/src/index.ts daemon   # stay up and fire wakes as they come due

bun run chat "spawn job: list files"      # a sub-agent does one job and returns a summary
bun build --compile apps/runner/src/index.ts --outfile dist/eva-runner   # one binary
```

**The interface is a page, not a terminal.** `eva page` prints a loopback link
with a one-time session token. The page is the whole interface: a full-bleed HUD
with the presence in the middle, the runs and the approval cards down the left
rail, telemetry on the right, and the conversation under the orb. The presence
has one silhouette per state, and every one of them is fed by the runner's run
state machine, so the orb and the audit log cannot disagree. Silence is not
calm: two seconds without a heartbeat from the runner is `offline`, not the last
state held on screen. A card is minted by the runner with an HMAC over its
fields, and a decision needs that hash, once, before it expires. The presence can
show `waiting_approval` and it can never approve anything.

**Voice stays on the laptop.** Hold the talk key and the microphone opens; the
clip is transcribed by whisper.cpp on the machine, the transcript goes in as an
ordinary message, and the answer can be read back through piper. Both are off by
default (`voice.stt.kind: "none"`), and with no recogniser configured the page
carries no microphone control at all. A hosted recogniser is refused rather than
offered as a fallback, because a fallback is what gets used at 2am and the audio
is the thing that must not leave the machine. Detail and the Darija question:
[reference/09-voice.md](reference/09-voice.md).

**It remembers, and it keeps its own time.** Two things outlive a conversation: what
it knows about him, and work it scheduled for later. Both are rows in the same SQLite
file, so both survive a crash and show up in `eva runs`.

```
you> remember prefers short answers with no filler
  [memory.remember ok memory.remember]
you> remind me check the build
  [wake.create ok wake.create]
```

The facts are rendered into `~/.eva/knowledge/` after every write (`about-me.md`,
`preferences.md`, `index.md`), so what it knows is a file he can read, diff and delete.
The prompt carries the recent turns verbatim, a rolling summary of everything older, and
the facts that match the message, under a character ceiling, so a long conversation costs
about what a short one does. "Forget that" is a delete, and deleting is the one memory
action that always asks.

A wake is a prompt that comes back later, through the same `ask()` as anything he types:
same tools, same tiers, same approval card. A wake that came due while the machine was
off is delivered once, late, and says how late it is.

**No API key is needed to try it.** The shipped `eva.config.ts` points
`roles.chat` at the `stub` provider, which is a real AI SDK language model with a
deterministic script, so the loop, the tools, the tiers and the audit trail are
all exercised without a network call. To use a real model, put a key in `.env`
and change one line:

```ts
roles: { chat: { model: "anthropic/claude-sonnet-5-5", fallback: ["openai/gpt-6.2-sol"] } }
```

**Keys go in the keyring, not in a file.** Paste them into the dashboard (`eva ui` prints a
loopback link with a one-time token) or set them from the shell, and a config that says
`env:OPENAI_API_KEY` picks them up with no change:

```
read -rs KEY; printf %s "$KEY" | bun run apps/runner/src/index.ts secret set OPENAI_API_KEY
```

The dashboard is write-only: it shows a name as set or missing and never returns a value.
`eva status` shows which providers have a key and where the store lives. On a machine with
no Secret Service running it falls back to an encrypted file and says so.

**A provider is data, not a config block.** eva ships a catalog: Anthropic,
OpenAI, Groq, DeepSeek, OpenRouter, Together and a local Ollama. One of those
needs nothing but its key, and the models it serves are asked for from its own
`GET /models` rather than listed in a file, because a hand-maintained list is
what offered ids a provider had retired. Anything else is added in the
dashboard's Providers section with a name, a base URL and a key; it is stored in
`~/.eva/providers.json` and the key goes to the keyring, never to that file.
`eva.config.ts` keeps the roles, the workspace, voice and the caps, and nothing
else.

**Several keys for one provider.** A provider entry may name more than one key,
in the order they should be tried:

```json
{ "providers": { "groq": { "baseURL": "https://api.groq.com/openai/v1",
                           "keys": ["GROQ_API_KEY", "GROQ_KEY_2"] } } }
```

The names live in `~/.eva/providers.json`; the values stay in the keyring. A 429
or a quota error moves the call to the next key and puts the one that was
throttled to sleep for its `Retry-After` (a minute when the provider does not
say, capped at fifteen). The same pool covers the model call and model discovery,
so a throttled key is rotated out of the way in both. When every key is cooling,
the error says so and names each key with its reason and when it comes back,
rather than passing a provider error through. The dashboard shows each key as a
slot with its state and never its value.

**What a model can do is asked, not guessed.** The dashboard shows, for each
model a provider serves, whether it takes images, uses tools and streams. That
comes from the provider's own `/models` metadata where it publishes any (kept in
the same cache as the model list, so it works with no network), from a short map
of well-known families where it publishes nothing, and otherwise from nothing at
all: an unknown model is shown without a claim and the call is allowed, because a
refusal eva cannot explain is worse than the provider's own error.

`eva status` shows every provider, whether its key is set, and the host list the
egress wrapper allows. It never prints a key.

**What an approval looks like.** Reads inside the workspace run free. A write
inside the workspace is medium and runs at the keyboard, asks from a remote
channel. Anything outside the workspace, and any command not on the allowlist,
is high: it stops and shows the literal input, and a plain Enter is a deny.

```
$ bun run chat "run hostname"
  approval needed: shell.exec  [high]
  why: Runs hostname, which is not on the allowlist.
  rule: shell.unknown
  input: { "argv": ["hostname"] }
  allow this? [y/N] y
  [shell.exec ok shell.unknown approved by cli:keyboard]
```

Refused outright, whatever anyone approves: `sudo`, a shell string like
`bash -c`, `rm -rf /`, writing a `.env`, and any path under `~/.ssh`, `~/.aws`,
`~/.config/gh`, `~/.gnupg`, `~/.config/gcloud` or the keyring.

## Layout

```
apps/runner/       the CLI: config, database, approval card, loop
apps/relay/        M2. placeholder
apps/ui/           M4. placeholder
packages/core/     model resolution, fallback, the agent loop, the tool bridge
packages/tools/    tool definitions, the tier table and the policy engine
packages/config/   eva.config.ts schema, env loading, secret resolution
packages/memory/   SQLite schema, migrations, the audit queries, facts, wakes, the knowledge rendering
packages/protocol/ zod shapes shared across every boundary
```

## Reference

| File | What it covers |
| --- | --- |
| [reference/00-plan.md](reference/00-plan.md) | What eva is, v1 scope, non-goals, why the build order is what it is, effort and cost |
| [reference/01-architecture.md](reference/01-architecture.md) | The moving parts, the runner/relay protocol, package layout, model routing, storage |
| [reference/02-security.md](reference/02-security.md) | Threat model, approval tiers, secrets, prompt injection, kill switch, audit trail |
| [reference/03-roadmap.md](reference/03-roadmap.md) | M0 to M5 with acceptance tests, including M1.5 the project sandbox, M2.5 integrations, M3 memory and wakes, and M4.5 screen and input |
| [reference/04-open-questions.md](reference/04-open-questions.md) | The decisions still open, each with the default I would pick |
| [reference/05-presence.md](reference/05-presence.md) | Two reference reels read frame by frame, the presence layer, and the visual language we adopted from the second one |
| [reference/06-linux-runner.md](reference/06-linux-runner.md) | CachyOS and Hyprland specifics: Bun, systemd, input and capture, the three coordinate spaces, packaging |
| [reference/07-integrations.md](reference/07-integrations.md) | MCP as the integration mechanism, what each provider really offers, OAuth and the keyring |
| [reference/09-voice.md](reference/09-voice.md) | Where voice runs: local recognition, local or chosen voice out, the phone case and its bill |
| [reference/08-memory-and-self-improvement.md](reference/08-memory-and-self-improvement.md) | Writing as it goes instead of at shutdown, what it learns as a growing file, and the leash on changing its own code |
| [reference/10-darija-eval.md](reference/10-darija-eval.md) | The twenty-sentence Darija test set, what each sentence tests, and how the error rate is scored |
| [VERIFICATION.md](VERIFICATION.md) | The verification record: one row per load-bearing claim, its verdict and its primary source, and the log of every doc edit a verdict forced |

## The stack, in one line

CachyOS (Arch family), Hyprland with DankMaterialShell on Wayland, Bun and TypeScript, Vercel AI SDK for models, MCP for accounts, SQLite for memory. No Node shim, no Electron.

## Ground rules

1. **No secrets in the repo.** Keys live in `.env` for development and in the OS keyring once installed. `.env.example` lists names only.
2. **No shell the agent cannot be stopped from.** Every dangerous call is inside an allowlist or waits for an approval. Deny beats ask beats auto.
3. **Local-first.** Memory, transcripts and machine access stay on the laptop. The relay carries messages in flight and keeps nothing.
4. **The model proposes, the policy engine decides.** Nothing the model says can raise its own permissions.

## License

MIT, in [LICENSE](LICENSE). Use it, fork it, learn from it. If you find a hole in the approval model, an issue is more useful to me than a patch.
