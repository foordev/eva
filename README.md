# eva

A personal AI agent that runs on my laptop and answers from anywhere.

Status: **planning**. This repo holds the plan and the decisions behind it. No code yet, on purpose.

Runs on my laptop: **CachyOS** (Arch family), **Hyprland** with DankMaterialShell on Wayland, built with **Bun and TypeScript**. No Node shim, no Electron.

Four things make eva different from a chat window:

1. **Any model.** The model layer is config, not a commitment. One agent, swap the provider per task or per run: Anthropic, OpenAI, Google, OpenRouter, Groq, DeepSeek, xAI, a local Ollama, or a single Vercel AI Gateway key.
2. **Real hands.** It reads and writes files, runs commands, takes screenshots and opens apps on the machine, inside a permission model I set and can revoke.
3. **Reachable.** A message from my phone reaches the laptop at home, and the answer comes back the same way.
4. **My accounts.** Gmail, Calendar, Drive, Docs, Sheets and Notion through their MCP servers, with the permissions I already have, and an approval before anything goes out as me.

## Read in this order

| File | What it covers |
| --- | --- |
| [docs/00-plan.md](docs/00-plan.md) | What eva is, what v1 does, what it deliberately does not do, and why the build order is what it is |
| [docs/01-architecture.md](docs/01-architecture.md) | The moving parts, the runner/relay protocol, package layout, model routing |
| [docs/02-security.md](docs/02-security.md) | Threat model, approval tiers, secrets, prompt injection, kill switch, audit trail |
| [docs/03-roadmap.md](docs/03-roadmap.md) | Milestones with acceptance tests, in build order |
| [docs/04-open-questions.md](docs/04-open-questions.md) | The decisions still open, each with the default I would pick |
| [docs/05-presence.md](docs/05-presence.md) | The reference that kicked this off, what it shows, and the presence layer we build to beat it |
| [docs/06-linux-runner.md](docs/06-linux-runner.md) | The CachyOS specifics: Bun, systemd, Hyprland input and capture, the three coordinate spaces, packaging |
| [docs/07-integrations.md](docs/07-integrations.md) | MCP as the integration mechanism, what each provider really offers, OAuth and the keyring, how the tier table extends |

## Ground rules

1. **No secrets in the repo.** Keys live in `.env` locally, and in the kernel keyring or a `0600` file under `~/.config/eva` once the runner is installed. `.env.example` lists names only.
2. **No shell the agent cannot be stopped from.** Every dangerous call is either inside an allowlist or waits for an explicit approval. Deny beats ask beats auto.
3. **Local-first.** Memory, transcripts and machine access stay on the laptop. The relay carries messages in flight and keeps nothing.
4. **The model proposes, the policy engine decides.** Nothing the model says can raise its own permissions.
