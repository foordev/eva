# eva

A personal AI agent that runs on my laptop and answers from anywhere: any model, real access to the machine, my accounts, and an approval before anything goes out as me.

Status: **planning**. Version 0 of the plan, agreed 10 December 2026. No code yet, on purpose.

## Start here

**[PLAN.md](PLAN.md)** - the seven decisions, one page: reach, channel, models, approval, integrations, memory, and what runs on the laptop.

Everything below is the working out behind those seven.

## Reference

| File | What it covers |
| --- | --- |
| [reference/00-plan.md](reference/00-plan.md) | What eva is, v1 scope, non-goals, why the build order is what it is, effort and cost |
| [reference/01-architecture.md](reference/01-architecture.md) | The moving parts, the runner/relay protocol, package layout, model routing, storage |
| [reference/02-security.md](reference/02-security.md) | Threat model, approval tiers, secrets, prompt injection, kill switch, audit trail |
| [reference/03-roadmap.md](reference/03-roadmap.md) | M0 to M5 with acceptance tests, including M2.5 integrations and M4.5 screen and input |
| [reference/04-open-questions.md](reference/04-open-questions.md) | The decisions still open, each with the default I would pick |
| [reference/05-presence.md](reference/05-presence.md) | The Kalmax reel as the reference, what it shows, and the presence layer we build to beat it |
| [reference/06-linux-runner.md](reference/06-linux-runner.md) | CachyOS and Hyprland specifics: Bun, systemd, input and capture, the three coordinate spaces, packaging |
| [reference/07-integrations.md](reference/07-integrations.md) | MCP as the integration mechanism, what each provider really offers, OAuth and the keyring |
| [VERIFICATION.md](VERIFICATION.md) | The verification record: one row per load-bearing claim, its verdict and its primary source, and the log of every doc edit a verdict forced |

## The stack, in one line

CachyOS (Arch family), Hyprland with DankMaterialShell on Wayland, Bun and TypeScript, Vercel AI SDK for models, MCP for accounts, SQLite for memory. No Node shim, no Electron.

## Ground rules

1. **No secrets in the repo.** Keys live in `.env` for development and in the OS keyring once installed. `.env.example` lists names only.
2. **No shell the agent cannot be stopped from.** Every dangerous call is inside an allowlist or waits for an approval. Deny beats ask beats auto.
3. **Local-first.** Memory, transcripts and machine access stay on the laptop. The relay carries messages in flight and keeps nothing.
4. **The model proposes, the policy engine decides.** Nothing the model says can raise its own permissions.
