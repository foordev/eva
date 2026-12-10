# Roadmap

Six milestones. Each one ends with something I can actually use, and an acceptance test that either passes or it does not.

## M0 - Skeleton and model layer

Scope: pnpm workspace, TypeScript, zod config, `packages/core` with a chat loop, `roles.chat` with one provider and one fallback. A CLI that streams a reply.

Done when:
- `pnpm dev "explain this repo"` streams tokens from the configured model.
- Changing one line in `eva.config.ts` switches to a second provider, with no code change.
- A deliberately bad API key falls through to the fallback and the run records which model answered.
- `runs` and `messages` rows exist for every turn, with token counts.

## M1 - Tools and the policy engine

Scope: `packages/tools` with `fs.list`, `fs.read`, `fs.write`, `system.info`, `shell.exec`. A `policy.ts` with the tier table. Approval prompts on the CLI. The audit trail in `tool_calls` and `approvals`.

Done when:
- "list my projects and tell me which have uncommitted changes" produces several `fs.list` calls and one `shell.exec` per repo, all recorded.
- A write outside the workspace root is refused with a clear error, and the run continues rather than dying.
- `rm -rf /` and `sudo` are refused at the policy layer even if I approve, and the refusal is logged.
- Every tool call is reconstructable from the database a day later.

## M2 - Runner, relay, pairing, Telegram

Scope: the runner as a separate process, the relay with WSS and pairing, the Telegram channel, approval cards on the phone.

Done when:
- From Telegram on the phone, with the laptop lid shut on the desk: "what is on the laptop's desktop" returns the answer.
- A file write is requested from the phone, a card appears, denying it leaves the file untouched, approving it writes the file.
- Killing the relay connection mid-run produces a clear error on the phone, not a hang.
- The laptop asleep shows "device offline, queued" and delivers the answer when it wakes inside the queue TTL.

## M3 - Memory

Scope: rolling summaries, the `facts` table, FTS5 retrieval, the prompt assembler that combines recent turns, summary and facts.

Done when:
- It remembers a preference I stated days ago without me repeating it.
- A 200-turn conversation still answers in roughly the same time and token count as a 20-turn one.
- "Forget that" removes the fact from `facts` and from what gets retrieved.

## M4 - Voice and the desktop shell

Scope: the desktop app (tray, start/stop, kill switch, local chat), the presence layer (state orb, wake line by name, personality fragment), speech in and out, push to talk.

Done when:
- The app starts the runner on login and shows live state in the tray.
- The global hotkey stops a running job within a second, and the audit log records it.
- A spoken question gets a spoken answer, and the transcript lands in the same conversation as the text ones.
- The orb shows the real state: it is visibly different while a tool is running and while a job waits for approval, and it never shows "thinking" when the runner is offline.
- The first line of a new session greets me by name and reflects what we last worked on, without repeating itself two sessions in a row.

## M5 - Hardening

Scope: OS-level sandboxing for shell calls, egress allowlist enforcement, secret redaction pass, per-day budget with a hard stop, backups of the SQLite file, E2E between runner and relay.

Done when:
- A shell call cannot read `~/.ssh` even when the policy is set to permissive, because the sandbox says no.
- A run that hits the daily budget stops with a clear message instead of failing mid-step.
- Restoring from a backup reproduces the audit log exactly.

## Order and why

The permission model lands in M1, before the network exists in M2. The desktop shell lands late because the CLI and Telegram are enough to use it, and the shell is the part most likely to be rewritten once the flow is known.

## Things I expect to get wrong on the first pass

- The approval UX. Cards with raw argv are safe and unreadable. Cards with summaries are readable and lie. Start with argv, then add a plain-language line above it that is generated from the argv, never instead of it.
- The tool set. `shell.exec` will do 80% of the work and will be the thing that makes every other tool unnecessary, and also the thing that makes the agent dangerous. Expect to trim it later.
- Memory relevance. FTS5 will feel dumb within a week. Plan for embeddings in M3.5 rather than pretending keyword search is enough.
