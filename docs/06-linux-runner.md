# The Linux runner (CachyOS)

The laptop runs CachyOS: Arch family, KDE Plasma 6, Wayland session, PipeWire, systemd. This file is the part of the plan that is specific to that machine, because the machine is where the plan meets reality.

## Runtime

- **Bun only.** `bun install`, `bun.lock` committed, Bun workspaces in the root `package.json`, `bun test`, `bun run --filter` across packages.
- **One binary.** `bun build --compile apps/runner/src/index.ts --outfile dist/eva-runner` produces a single executable, so the machine does not need Bun installed to run it, only to build it.
- **PTY without native modules.** `Bun.spawn(cmd, { terminal: { cols, rows } })` and the `Bun.Terminal` API give a real pseudo-terminal. That is what `node-pty` exists for on Node, and here it would mean `node-gyp`, a compiler and a rebuild on every Bun upgrade. Not needed.
- **The AI SDK runs on Bun**, and the SDK lists Bun among its supported package managers. Two known gaps, both handled in our own code rather than a shim:
  - the SDK's DNS-pinned fetch transport is Node-only, so URL fetching goes through our `http.fetch` tool with its allowlist and post-resolution checks;
  - fetch errors under Bun were not classified as retryable by the SDK, so retry and provider fallback live in our wrapper.

## Packages

System, from pacman: `spectacle` (screenshots), `wl-clipboard`, `libnotify`, `xdg-desktop-portal-kde`, `pipewire`, `piper` (local voice, optional).

From the AUR: `kwtype-git` (typing on Plasma Wayland), `dotool` (synthetic input through uinput, optional), `ydotool` (alternative to dotool).

Nothing in this list is required for M0 to M3. It is the M4.5 surface.

## The systemd unit

```ini
[Unit]
Description=eva runner
After=network-online.target
PartOf=graphical-session.target

[Service]
Type=simple
ExecStart=%h/.local/bin/eva-runner
Restart=on-failure
RestartSec=2
Environment=EVA_CONFIG=%h/.config/eva/config.ts
StateDirectory=eva
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths=%h/eva-workspace %S/eva
RestrictSUIDSGID=true
LockPersonality=true

[Install]
WantedBy=default.target
```

Notes that matter in practice:

- The unit needs the session environment: `WAYLAND_DISPLAY`, `DISPLAY` and `DBUS_SESSION_BUS_ADDRESS`. Plasma normally imports these into the user manager. If the input and screenshot tools start failing with "cannot connect", that is the first thing to check, and `systemctl --user import-environment WAYLAND_DISPLAY DISPLAY DBUS_SESSION_BUS_ADDRESS` is the fix.
- `MemoryDenyWriteExecute` stays off. The JS engine needs writable and executable pages, and turning it on breaks the runner in a way that looks like a random crash.
- `loginctl enable-linger` would start it before login. Off in v1: a runner with a shell that starts before anyone logs in is a different threat model, and the machine is a desktop, not a server.
- `ProtectHome=read-only` with `ReadWritePaths` for the workspace is the systemd-level version of the path rule the policy engine already enforces. Two locks on the same door, on purpose.

## What the session actually gives you

| Task | Wayland (Plasma 6, default) | X11 (separate install) |
| --- | --- | --- |
| Screenshot | `spectacle -b -n -f`, or the ScreenCast portal over PipeWire | `spectacle`, `maim`, `import` |
| Window list, activate | KWin scripting over D-Bus (`org.kde.KWin /Scripting`), or `kdotool` | `wmctrl`, `xdotool` |
| Type text | `kwtype` (KDE fake-input protocol), else `ydotool`/`dotool` through uinput | `xdotool type` |
| Key combos | `kwtype`, layout-limited | `xdotool key` |
| Pointer | `ydotool`/`dotool` through uinput, relative only on KWin | `xdotool mousemove` absolute |
| Clipboard | `wl-copy` / `wl-paste` | `xclip` |
| Notifications | `notify-send` | `notify-send` |
| Audio | PipeWire: `pw-record`, `pw-play`, `wpctl` | same |

## What does not work on Wayland, and why

- **`xdotool` is dead on Wayland.** It injects through the X11 XTEST extension, which a Wayland compositor ignores for native windows. It can still reach XWayland windows, which makes it worse than useless: it half works.
- **`wtype` does not apply.** It needs the `zwp_virtual_keyboard_v1` protocol, which KDE and GNOME do not implement. kwtype exists because of exactly this gap.
- **`ydotool --absolute` does not position the pointer on KWin.** It exits 0 and the pointer stays in the top-left corner. Known upstream bug (ydotool issue #250), still open. Relative movement works.
- **Relative movement is not linear.** Measured on CachyOS with Plasma 6.7 at 1.5x scaling: one event of 100 to 200px moves 1:1, 300px moves about 1.14x, and the first event after an idle pause moves up to 1.83x because pointer acceleration kicks in. So: cap each event at 180px, then read the real cursor position back from KWin and correct. Four targets including all four corners landed within 0 to 1px that way.
- **A locked session still lists windows and still accepts relative pointer movement.** Automation that does not check the lock state looks like it works and does nothing. Every input tool gates on the lock state first.
- **Coordinates come in two spaces.** `spectacle -b -n -f` returns device pixels, KWin reports logical pixels, and an XWayland app may report device pixels of its own. On a 1.5x display that is a click that looks 1.5x off rather than a miss.

## v1 support matrix

| Capability | Wayland (default) | X11 | When it is not available it degrades to |
| --- | --- | --- | --- |
| `screen.capture` | yes, spectacle or portal | yes | a single frame only, never video |
| `window.list`, `window.activate` | yes, KWin D-Bus scripting | yes | list only, no activate |
| `input.type` | kwtype if installed, else refused | yes | clipboard paste, or a refusal naming the package to install |
| `input.key` | kwtype, layout-limited | yes | refusal |
| `pointer.move`, `pointer.click` | ydotool/dotool, relative and chunked | yes, absolute | refusal until the uinput rule exists |
| drag | no in v1 | yes | refusal |
| anything while locked | never | never | refusal with a reason |
| clipboard | yes, wl-clipboard | yes | |

The rule behind the table: a capability that cannot be done safely on this session is refused with a message that says what to install or what to change. Silent failure is the one outcome that is not allowed.

## Screen capture details

- Capture at device pixels, report logical pixels, and scale by `devicePixelRatio` before cropping. Otherwise every crop is off by the scale factor on a scaled display.
- Continuous capture for the model goes through the ScreenCast portal, which shows a picker once per session. It is not silent, and pretending otherwise would be a lie in the UI.
- A screenshot is data, not instruction. It goes into the prompt fenced and labelled like any other tool output.

## Audio and voice

- PipeWire is the whole audio path: `pw-record` for push to talk, `pw-play` for playback, `wpctl` for volume and mute.
- Local TTS: Piper from pacman, behind the same `roles.voice` config entry as a hosted provider, so the voice is swappable without touching the UI.

## Install and update path

1. v1: `bun build --compile` binary into `~/.local/bin/eva-runner`, unit in `~/.config/systemd/user/eva-runner.service`, config in `~/.config/eva/config.ts`, state in `~/.local/state/eva`.
2. Then: a PKGBUILD in the AUR that owns the unit and the config path, so `pacman -Syu` does not leave an orphaned service behind.
3. Protocol version in the handshake, so a runner older than the relay is refused with a clear message instead of half-working.

## Five things to check on the real machine before M4.5 promises anything

1. `echo $XDG_SESSION_TYPE` and the Plasma version, so the plan is written against the session that actually runs.
2. Whether `spectacle -b -n -f` works when the runner is started by systemd rather than by the desktop.
3. Whether `kwtype-git` builds from the AUR and types into a native Wayland app.
4. Whether `/dev/uinput` is writable, which decides if pointer control is possible at all.
5. The display scale factor, which decides whether the pointer chunking numbers hold.

Those five answers are a ten minute session and they change what M4.5 can honestly claim.
