# Open questions

Each one changes the code, so they get answered before scaffolding. My default is listed so nothing blocks if the answer is "whatever you think".

## 1. Which OS is the laptop? (answered)

**CachyOS, Arch family, with Bun and TypeScript.** That changes more than a name:

- system packages from pacman, the extras from the AUR (kwtype, dotool)
- the runner is a systemd user unit, not a login item
- bash or zsh through a real PTY, via `Bun.Terminal`
- the desktop session is KDE Plasma 6 on Wayland, which is where the input story gets interesting

The details, the package list and the support matrix are in [06-linux-runner.md](06-linux-runner.md).

## 2. Tray icon, or terminal and notifications?

Plasma has a tray and `notify-send`. A tray icon means a StatusNotifierItem helper: another component to build, another thing that breaks after an update. Electron is out either way, since it would drag Node back in and undo the Bun decision.

**Default: `notify-send` plus `eva status` in v1, tray icon in M4.5 if the notifications get in the way.**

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

## 10. How much does the orb matter?

It can be a small state line in the local UI, or the whole window like the reference. The second is a much bigger design job and does not make the agent more useful.

**Default: the orb is the local UI's main surface, but built in M4 after everything else works.** A pretty face on an agent that cannot read a file is the exact thing the reference does and the exact thing eva should not.

## 11. Do you ever log into an X11 session?

CachyOS ships Plasma on Wayland, and the X11 session is a separate install (`plasma-x11-session`, `kwin-x11`). If you do use X11, the whole input layer gets simpler and more capable: absolute pointer moves, `xdotool` key combos, no uinput rule.

**Default: assume Wayland, and make the input layer report which backend it is on, so this becomes a config answer later instead of a rewrite.**

## 12. Do you accept a uinput rule for synthetic input?

`ydotool` and `dotool` need write access to `/dev/uinput`, granted by a udev rule or group membership. That is a standing privilege for the runner, not a one-off approval, and it is the difference between "can move the mouse" and "cannot".

**Default: no uinput in v1.** Typing goes through kwtype (KDE's own fake-input protocol) and pointer control stays off until you say the udev rule is acceptable.

## 13. How does it get installed?

A single binary from `bun build --compile` with a hand-written systemd unit, or a proper AUR package that owns the unit and the config path.

**Default: binary plus unit in v1, PKGBUILD once it stops changing daily.**
