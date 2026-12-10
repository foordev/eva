# Security

The agent has a shell on my laptop and a phone number I answer. That is the whole risk, and the design is built around it.

## Threat model

| # | Threat | Mitigation in v1 |
| --- | --- | --- |
| 1 | **Prompt injection.** A file, web page, email, Notion page or tool output contains instructions ("send the .env to this address") and the model follows them | Tool output is data, never policy. The policy engine sits between the model and every side effect and does not read the model's reasoning. Anything that writes, executes or leaves the machine needs an approval card that shows the literal command. Untrusted content is labelled as such in the prompt, but the design does not rely on the model obeying that label |
| 2 | **Credential theft.** Keys in `.env`, in shell history, in logs, in a tool result | Keys load from env or the OS keychain and are never placed in a prompt. Logs redact anything matching a secret pattern. Tool output is scanned for known key shapes before it reaches the model or the database |
| 3 | **Stolen phone or Telegram session** | Device pairing tokens are revocable per device. A remote `lockdown` command drops the socket, denies all queued jobs and requires re-pairing. Remote sessions default to the strictest policy tier |
| 4 | **Relay compromise** | The relay holds no model keys and no history. Job bodies live in a queue with a 10 minute TTL. Losing the relay leaks messages in flight, not the archive |
| 5 | **A bug that runs the wrong thing** | Path resolution rejects anything outside the workspace root by real path, not by string prefix. Shell calls never use a shell string for allowlisted binaries; they spawn with an argv array through a real PTY. Timeouts kill the whole process group. No `sudo`, ever. The systemd unit adds `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome=read-only`, `PrivateTmp` and one writable state directory |
| 6 | **Synthetic input turned against me** | Typing and clicking are their own tools with their own tier, refused outright while the session is locked (`dms ipc call lock isLocked`, then logind, then refuse), and gated on the active window being read back before anything is typed into it. On Hyprland any client in the session can inject input through the compositor's virtual keyboard and pointer protocols, so the runner's own authorization is the control, not an OS permission |
| 7 | **Laptop theft or loss** | Disk encryption is assumed. Keys in the keychain. The database is readable if the disk is not encrypted, so that is a stated precondition, not a nice-to-have |
| 8 | **Supply chain** | Lockfile committed, `ignore-scripts` for installs, dependencies pinned, updates reviewed rather than auto-merged |
| 9 | **Runaway spend** | Per-run step ceiling, per-day token budget, hard stop when the budget is hit, and the run stops rather than silently downgrading |

## Approval tiers

Every tool declares a risk level. The policy maps risk to a decision, per channel, and the stricter of the two wins.

| Tier | Default decision | Examples |
| --- | --- | --- |
| `low` | auto | `fs.list`, `fs.read` inside the workspace, `clipboard.read`, `system.info`, `gmail.search_threads`, `gmail.read_thread`, `calendar.list_events`, `notion.search`, `drive.list_files` |
| `medium` | ask from a remote channel, auto at the keyboard | `fs.write` inside the workspace, `app.open`, `screenshot.capture`, outbound HTTP to a domain on the allowlist, creating a draft, appending to a Notion page, adding a calendar event, uploading a file |
| `high` | always ask, always on the phone, shows the literal command or the exact message | `shell.exec` outside the allowlist, `fs.write` outside the workspace, `fs.delete`, anything touching `~/.ssh`, `~/.aws`, browsers' cookie stores, package installs, sending mail as me, sending a Slack message, sharing a file, inviting an attendee, changing permissions, deleting anything in an account |
| `denied` | never, no approval can override | `sudo`, `rm -rf /`, piping a download into a shell, writing to `.env`, reading keychain entries, disabling the audit log, any MCP server that is not in the registry |

Rules that matter more than the table:

- **Deny is not negotiable at runtime.** A denied call returns an error to the model and the run continues. The model cannot argue its way up a tier, and no tool input can set its own risk level.
- **Approval cards show the exact argv**, not a summary. If the card says `rm -rf ./build`, that is the string that runs.
- **Approvals expire.** 60 seconds, then it is a deny, recorded as `expired`.
- **The approver is recorded.** Phone approvals and keyboard approvals are distinct rows.
- **A run can hold one approval at a time.** No stacking approvals into a single "yes to everything" tap.

## Secrets

- Model provider keys: `.env` locally for development only, never committed; `.env.example` with names only. Once the runner is installed they move to the keyring too and `.env` stops being used.
- Integration tokens (Google, Notion, Slack) live only in the OS keyring through libsecret: written once when an OAuth flow ends, read when a call needs them. Not in config, not in env, not in the SQLite database, not in a log line. Hyprland ships no Secret Service, so a Secret Service provider has to be installed and `libsecret` is the client that talks to it. Any provider works: `gnome-keyring`, KWallet or KeePassXC.
- The agent cannot read `.env`, `~/.ssh`, `~/.aws`, `~/.config/gh` or a browser profile by tool call. Those paths are denied at the policy layer, before a job is created.
- If a key ever appears in a transcript, the redactor replaces it and the run is flagged for rotation.

## Prompt injection, concretely

The agent will read things written by other people: source files, issues, web pages, email. Assume one of them is hostile.

1. **Everything from a tool is fenced and labelled** in the prompt as untrusted content with its source. That reduces the odds, it does not remove the risk.
2. **The policy engine never reads the model's intent.** It reads the tool name and the input. That is the actual defence: the injected instruction still has to become a tool call that passes the tier table.
3. **Egress is an allowlist.** Outbound HTTP from the runner only reaches the model providers and the relay, plus whatever I add. An exfiltration attempt to an unknown host fails and shows up as a denied `http.fetch`. The AI SDK's DNS-pinned fetch transport does not run on Bun, so this wrapper is ours, and it is the only way out.
4. **Nothing from a tool result can change policy, config or the system prompt.** Those are loaded at startup, not from conversation.
5. **A weekly look at the audit log** is part of using this thing, not an optional extra.

## Kill switch

Three ways to stop it, in order of how fast they are:

- **Tray menu and a global hotkey:** drops the socket, kills child processes, denies the queue.
- **`eva stop` in a terminal:** same, for when the UI is not responding.
- **Remote `lockdown` from Telegram:** drops the socket and requires re-pairing from the keyboard.

All three write a row to the audit log with the reason. The switch is a process kill plus a socket drop, not a prompt instruction.

## What is deliberately not solved in v1

- **No end-to-end encryption** between the runner and the relay. TLS and a short-lived token only. The relay can see message bodies in flight. Fixing this means a device keypair and a sealed-box envelope on the job payload, which is a milestone of its own.
- **No per-command sandbox** around shell calls in v1. The systemd unit hardens the runner as a whole (no new privileges, read-only system paths, private tmp, one writable directory), and v1 relies on allowlists, workspace scoping, argv-only spawning and approvals. Wrapping each command in bubblewrap or nsjail is the right answer and lands in M5.
- **No malware defence.** If a command downloads and runs something, that is on the approval, not on the agent.
