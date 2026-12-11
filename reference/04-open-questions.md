# Open questions

Each one changes the code, so they get answered before scaffolding. My default is listed so nothing blocks if the answer is "whatever you think".

## 1. Which OS is the laptop? (answered)

**CachyOS, Arch family, with Bun and TypeScript.** That changes more than a name:

- system packages from pacman, the extras from the AUR (wlrctl, wtype)
- the runner is a systemd user unit, not a login item
- bash or zsh through a real PTY, via `Bun.Terminal`
- the desktop is Hyprland with DankMaterialShell, Wayland only, which is where the input story gets interesting

The details, the package list and the support matrix are in [06-linux-runner.md](06-linux-runner.md).

## 2. Tray icon, or terminal and notifications?

DankMaterialShell already owns the notification daemon and the tray, so `notify-send` lands in the shell the user already looks at. A separate tray icon would mean a second StatusNotifierItem host: another component to build, another thing to break after an update. Electron is out either way, since it would drag Node back in and undo the Bun decision.

**Default: `notify-send` plus `eva status` in v1, a DMS launcher entry in M4, no separate tray app.**

## 3. First remote channel: Telegram or a web page?

Telegram is a bot token, works on any phone, supports inline buttons for approvals, and needs no app store. The web page is nicer to look at and needs auth, hosting and a PWA install.

**Default: Telegram first**, web page in M2.5 as a read-only view of runs.

## 4. Which providers do I already have keys for?

This decides what M0 wires first and whether a local Ollama is worth setting up. Anything with an OpenAI-compatible API is one config block.

**Default: one hosted provider plus Ollama on the laptop** as the offline fallback.

## 5. Default autonomy level

Two sane settings: "read freely, ask before write and exec" or "ask before anything outside a small allowlist".

**Default: read freely, ask before write and exec**, and always ask from a remote channel regardless.

## 6. Where does the relay live?

A tiny always-on Node service (Fly.io class) gives full control of the socket. Supabase Realtime gives hosted WebSockets with no server to run, at the cost of a dependency in the middle.

**Default: own relay on a small host.** It is ~200 lines and it is the piece I most want to understand completely.

## 7. Does the agent get a browser in v1?

Playwright on the laptop would let it actually use websites, and would also multiply the prompt-injection surface.

**Default: no browser in v1.** `http.fetch` with an allowlist covers reading pages. Browser automation is M3.5 with its own approval tier.

## 8. Cost ceiling

A hard monthly cap that stops the agent, or a soft warning?

**Default: hard cap**, set at a number I am comfortable losing in a bad week, adjustable in config.

## 9. Voice: hosted TTS or local?

A hosted voice (ElevenLabs, OpenAI, Google) sounds better and costs per character. A local voice (Piper, Kokoro) is free and offline and sounds flatter. On CachyOS, Piper is one pacman install away and PipeWire is already the audio stack, so the local path is cheap to keep.

**Default: hosted for the main voice, local as the offline fallback**, behind one `roles.voice` entry so swapping is a config edit.

**Settled on 10 December 2026, in one direction only.** Speech in is local, not a
default but a rule: a hosted recogniser receives a recording of the room, and the
local path exists, so it is refused rather than offered as a fallback. Speech out
stays the question above, because it carries words rather than audio. Detail in
[09-voice](09-voice.md).

## 10. How much does the orb matter?

It can be a small state line in the local UI, or the whole window like the reference. The second is a much bigger design job and does not make the agent more useful.

**Default: the orb is the local UI's main surface, but built in M4 after everything else works.** A pretty face on an agent that cannot read a file is the exact thing the reference does and the exact thing eva should not.

## 11. Does eva get a DMS widget, or a plain local web page?

DankMaterialShell is Quickshell plus a Go backend, so a panel widget or a launcher entry would look native. A web page on 127.0.0.1 works regardless of the shell and is one thing to build.

**Default: web page first in M4, a DMS launcher entry right after, a real DMS widget only if the web page feels foreign on that desktop.**

## 12. Is there any reason to keep the uinput route?

On Hyprland, typing, clicks and key combos all go through the compositor's own protocols, so the `/dev/uinput` rule the earlier KWin plan needed is not required at all. It would only buy drag, plus a fallback if a protocol ever regresses, and it costs a standing privilege that has to be granted and later revoked.

**Default: skip it. If drag turns out to matter, revisit it then, as an explicit opt-in with its own udev rule.**

## 13. How does it get installed?

A single binary from `bun build --compile` with a hand-written systemd unit, or a proper AUR package that owns the unit and the config path (and could pull `wlrctl` and `wtype` as dependencies).

**Default: binary plus unit in v1, PKGBUILD once it stops changing daily.**

## 14. Which account first?

Google Workspace is the one with the awkward history (OAuth verification), and it is also the one with the most day to day value. Notion is the easiest to wire.

**Default: Google first, Gmail read-only, then Calendar and Drive read, then Notion. Sending is a later step behind its own approval.**

## 15. Which Google account is eva?

The personal-mode OAuth client is tied to one Google account, so this is a real choice rather than a detail. `the address on his GitHub account` is the account already connected here.

**Default: `the address on his GitHub account`, and the registry records it next to the scopes so a second account later is a visible addition, not a silent one.**

## 16. May eva ever send mail without me reading it first?

Drafts are cheap to get wrong and cheap to fix. Sends are not: once it leaves, it is out.

**Default: never. Drafts are medium tier, sending is always a card on the phone with the recipients and the body. If a "send without asking" mode ever exists, it is per-recipient and off by default.**

## 17. Are third-party MCP servers allowed at all?

Community Google servers and random GitHub MCP servers exist for everything. Each one would hold a token that can read the account it is pointed at, and none of them is the provider.

**Default: no. Only provider-hosted, official servers. Adding one is a deliberate registry entry with its own approval tier, not a config line I can paste from a blog post.**

## 18. Is Slack in scope?

Slack's MCP server is official but built for approved apps: a registered app, admin sign-off, no dynamic registration. He does not use Slack today.

**Default: out of scope. Revisit only if a workspace appears that he administers.**

## 19. What if the AI SDK does not hold up on Bun?

The vendor lists Bun as a supported package manager but publishes no Bun support statement for the SDK itself, and `vercel/ai` has open Bun-specific bugs. M0 is where this is settled with one provider, streaming, a tool call and a fallback hop. If it breaks, the options in order of cost: pin the SDK version and keep our own retry and fetch wrappers; run `core` under Node as a sidecar while the runner stays on Bun; or replace the model client with a thinner one that speaks the provider's HTTP API directly and loses the tool loop and provider adapters with it.

**Default: pin and wrap first. A Node sidecar for `core` only if the SDK breaks outright, and never for the runner, since the runner is where the PTY and the machine access live.**

## 20. Does eva support Hyprland older than 0.55?

The dispatcher surface moved to Lua in 0.55, `hyprctl dispatch movecursor X Y` is gone on current releases, and 0.57 removed legacy config support outright. Supporting older releases means a second adapter for a form that upstream has already deleted.

**Default: 0.55 and newer only, refused below with a message that names the version. One adapter, no guessing.**

## 21. Rootless podman, or rootless Docker?

Both work and both are rootless, which is the part that matters. Podman runs containers as the user with no daemon to keep alive and no group membership to grant, it is in the Arch repos, and its rootless networking needs no root helper. Docker rootless needs a daemon and a systemd user unit, and every guide for it opens by telling you not to run root Docker with the socket mounted in.

**Default: podman, rootless, from pacman. The runtime is one config field, so Docker rootless stays a one-line swap if podman annoys him.**
## 22. Does eva also drive a human-facing workspace tool?

aerovato's `container` gives a person a persistent dev shell per project with their coding harnesses already installed. That is a different product from `sandbox.exec`: it mounts the project read-write, mounts harness configs and optionally `~/.ssh` into the container, keeps network access, and stops containers that have had no attached shell for five minutes. Useful to him directly, wrong to put under an approval card.

**Default: no. eva does not wrap or depend on it in v1. If he installs it for his own sessions, eva leaves it alone. Revisit only if he ends up living in it, and then as one action that opens his workspace, not as the thing `sandbox.exec` relies on.**
## 23. When does the container stop being enough?

A container shares the host kernel. That is the right trade while the code inside it is his: a project he wrote, its build, its tests. It stops being right the day eva runs code that came from someone else, because then a kernel bug or a container escape is the difference between a bad afternoon and a compromised laptop.

The next rung exists. A microVM has its own kernel, and Firecracker publishes a boot under 125 ms per microVM (https://firecracker-microvm.github.io/). The per-agent tools around it are real but young, checked 10 December 2026: microagent (geoffbelknap, Go, Apache-2.0), boxi / tryboxi (karthikponna, Go, MIT, "disposable Linux microVMs on your own machine"), agents-sandbox (inoio, Go, GPL-3.0, "each project in an isolated microVM with host-side secret injection"), agentverk / `agv` (einarfd, Rust, Apache-2.0, per-agent VM over QEMU or Apple Virtualization), and a Kubernetes SIG project also called agent-sandbox for the cluster case. Most are one-person projects with tens of stars, and none of them belongs under a systemd unit tonight.

**Default: stay on the container. Trigger to revisit: the first job where eva runs code that came from someone else**, such as a repo he has not read, an install script from an untrusted project, or a third-party skill that ships commands. At that point a microVM becomes the answer, behind the same `sandbox.exec` interface, so the swap is a config field rather than a rewrite.

## 24. What happens to a wake that came due while the laptop was asleep?

Three options: deliver it once, late, with the delay stated; replay every missed fire in order; or collapse a cadence wake into one run. Replay is the one that surprises people, because twenty missed "check the build" fires arrive as twenty runs and twenty messages. Collapsing is the right answer for cadence wakes and wrong for a one-off reminder, which is why the kind of wake decides.

**Default: deliver once, late, with the delay stated, and collapse cadence wakes into a single run. Pending wakes capped at 20, oldest dropped with a note.**

## 25. Should a child's medium-tier calls ask at the keyboard?

Eva's own medium-tier calls are auto at the keyboard (`approvals.mediumAtKeyboard`). A child is a different thing: a narrow job, often started from the phone, and its card is cheap to answer. Auto is what the tier table says; ask is the tightening.

**Default: ask for children (`subagents.childMediumAtKeyboard: "ask"`), auto for eva. If the cards turn out to be noise on a task he runs often, the knob is one line, and it is per config rather than per child.**
