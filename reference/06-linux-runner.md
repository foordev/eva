# The Linux runner (CachyOS, Hyprland)

The laptop runs CachyOS: Arch family, Hyprland as the compositor, DankMaterialShell on top of it, PipeWire, systemd. This file is the part of the plan that is specific to that machine.

Hyprland has no X11 session. That deletes half of the previous version of this file: no KWin, no spectacle, no kwtype, no X11 fallback. What replaces it is better, because a wlroots compositor implements the input protocols directly.

## Runtime

- **Bun only.** `bun install`, `bun.lock` committed, Bun workspaces in the root `package.json`, `bun test`, `bun run --filter` across packages.
- **One binary.** `bun build --compile apps/runner/src/index.ts --outfile dist/eva-runner` produces a single executable, so the machine needs Bun to build it, not to run it.
- **PTY without native modules.** `Bun.spawn(cmd, { terminal: { cols, rows } })` and `Bun.Terminal` give a real pseudo-terminal. That is what `node-pty` exists for on Node, and here it would mean `node-gyp`, a compiler and a rebuild on every Bun upgrade.
- **The AI SDK on Bun is a claim to test, not a documented fact.** Bun is a supported package manager, but the vendor publishes no Bun support statement for the SDK and `vercel/ai` has open Bun-specific bugs (3278, 12042), so M0 has to prove the SDK path itself. Two known gaps on top of that, both handled in our own code rather than a shim:
  - the SDK's DNS-pinned fetch transport is Node-only, so URL fetching goes through our `http.fetch` tool with its allowlist and post-resolution checks;
  - fetch errors under Bun were not classified as retryable by the SDK, so retry and provider fallback live in our wrapper.

## Packages

System, from pacman: `hyprland`, `grim`, `slurp`, `wl-clipboard`, `libnotify`, `jq` (for `hyprctl -j`), `xdg-desktop-portal-hyprland`, `pipewire`, `piper` (local voice, optional), and DankMaterialShell per its own install instructions.

From the AUR: `wlrctl` (pointer buttons and scrolling through wlr-virtual-pointer), `wtype` (typing through virtual-keyboard), optionally `ydotool` or `dotool` if the uinput route is ever wanted.

Nothing in this list is needed for M0 to M3. It is the M4.5 surface.

## The systemd unit

```ini
[Unit]
Description=eva runner
After=network-online.target graphical-session.target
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

- **The unit has to live inside the session.** `hyprctl` finds Hyprland through `HYPRLAND_INSTANCE_SIGNATURE`, which only processes in the session have, and the same is true for `WAYLAND_DISPLAY`, `XDG_RUNTIME_DIR` and `DBUS_SESSION_BUS_ADDRESS`. If the session is started through a session manager that exports its environment to the systemd user manager, this is already done. If not, running `systemctl --user import-environment HYPRLAND_INSTANCE_SIGNATURE WAYLAND_DISPLAY XDG_RUNTIME_DIR DBUS_SESSION_BUS_ADDRESS` at session start is the fix, and the runner should fail loudly with "no Hyprland instance in the environment" rather than half working. Put that call in the config format the release actually loads: Hyprland 0.57 removed legacy `hyprland.conf` support outright (PR 15539), so on current releases it goes in the Lua config, and an old `exec-once = ...` line will simply never run.
- **`graphical-session.target` may not exist** on a plain Hyprland session. If it does not, start the unit from `exec-once` instead of `WantedBy`, and keep `PartOf` out.
- `MemoryDenyWriteExecute` stays off. The JS engine needs writable and executable pages, and turning it on breaks the runner in a way that looks like a random crash.
- `loginctl enable-linger` would start it before login. Off in v1: a shell that starts before anyone logs in is a different threat model, and this is a desktop.
- `ProtectHome=read-only` plus `ReadWritePaths` for the workspace is the systemd-level version of the path rule the policy engine already enforces.

## What the compositor gives you

Hyprland ships the protocols that used to be the hard part. In its own tree: `virtual-keyboard-unstable-v1`, `wlr-virtual-pointer-unstable-v1`, `wlr-screencopy-unstable-v1`, `wlr-foreign-toplevel-management-unstable-v1`, `wlr-data-control-unstable-v1`, `wlr-layer-shell-unstable-v1`, `wlr-output-management-unstable-v1`.

The consequence: **input injection is a compositor feature here, not a kernel privilege.** No `/dev/uinput`, no udev rule, no group membership, nothing standing to revoke.

| Capability | Mechanism | Privilege |
| --- | --- | --- |
| Screenshot, whole layout | `grim` (wlr-screencopy) | none |
| Screenshot, one monitor | `grim -o <output>` | none |
| Screenshot, region | `grim -g "x,y wxh"` in layout units, or `slurp` to pick | none |
| Window list | `hyprctl -j clients` (title, class, pid, workspace, at, size) | none |
| Active window | `hyprctl -j activewindow` | none |
| Focus a window | `hyprctl dispatch` with `hl.dsp.focus({ window = ... })` | none |
| Close or kill a window | `hl.dsp.window.close()`, `hl.dsp.window.kill()` | none |
| Cursor position, absolute | `hl.dsp.cursor.move({ x = ..., y = ... })` | none |
| Cursor position, read | `hyprctl cursorpos` | none |
| Click, scroll | `wlrctl pointer click`, `wlrctl pointer scroll` (wlr-virtual-pointer) | none |
| Typing | `wtype` (virtual keyboard), or `wlrctl keyboard type` | none |
| Key combos and shortcuts | `hl.dsp.send_shortcut({ window, mods, key })` | none |
| Clipboard | `wl-copy` / `wl-paste` | none |
| Notifications | `notify-send`, rendered by DankMaterialShell | none |
| Audio | PipeWire, or `dms ipc call audio ...` for the same OSD a keypress shows | none |
| Drag | not in v1: wlrctl has no drag, Hyprland's drag is a mouse-bind concept | refused |

Two honest caveats on typing:

- `wtype` types through the virtual keyboard using its own keymap. On a layout that is not plain US, text can come out as the wrong characters, and the fix is passing the right keymap rather than adding sleeps. Verify on the real machine before promising it.
- `wtype` sends keys to the focused client. It does not reliably trigger compositor keybinds. Key combos go through `send_shortcut`, which targets a window on purpose, so the two paths stay separate.

## Where code work runs: a rootless container, not the host

The sandbox model itself is in [02-security.md](02-security.md#the-sandbox-model). The parts specific to this machine:

- **`podman` from pacman**, rootless, no daemon, no `docker` group, nothing running as root. `podman info` as the user is the whole install check.
- **The container gets the project and the scratch directory, nothing else.** Not `$HOME`, not `$XDG_RUNTIME_DIR`, and in particular not the Wayland socket, which is exactly why the desktop tools cannot live in there.
- **The desktop tools are host tools and stay host tools.** `hyprctl` needs `HYPRLAND_INSTANCE_SIGNATURE` and the compositor socket in `$XDG_RUNTIME_DIR`; `grim`, `wlrctl` and `wtype` need the Wayland socket. Mounting those in would hand the container the whole session, which is the opposite of a sandbox, and it would still be the wrong place for them.
- **Stopping the runner stops the containers.** `systemctl --user stop eva-runner` is one of the kill switches, so a stop has to take the podman children with it or it leaves a container running with nobody watching.
- **One image per project**, pinned by tag or digest in config. `node:22` for the Next.js case is the first one worth having.

## The three coordinate spaces, and why this is now the hard part

Hyprland reports different things in different units, and mixing them is how an agent clicks 1.5x off:

| Space | Who reports it | Example at 1920x1080, scale 1.25 |
| --- | --- | --- |
| Monitor device pixels | `hyprctl -j monitors` (`width`, `height`) | 1920 x 1080 |
| Layout units | `hyprctl -j clients` (`at`, `size`), `hyprctl cursorpos`, `grim -g` | 1536 x 864 |
| Screenshot pixels | whatever we send the model | 1280 x 720 if we downscale by 2/3 |

Rules the runner has to hold:

- **The screenshot is the coordinate system.** The model returns coordinates in the image it saw, so the image we send defines the space, and conversion happens at the edge: screenshot to layout before any `hyprctl` call, layout to screenshot after any read.
- **Cap the image ourselves.** Providers silently shrink images over roughly 1.15 megapixels or 1568px on the long edge, and when they do, every coordinate the model returns is in a space we no longer know. Downscale to a size we chose, and make `grim -s` do it so the capture is already in that space.
- **`grim` truncates sizes.** A scale of 0.8333 on an 864px height lands on 719.99 and comes out 719. Nudge the scale or round up, or a one-pixel drift becomes a crop that is one row short.
- **Multi-monitor:** client coordinates are global layout coordinates across the whole layout, not per-monitor. Capture per monitor with `grim -o`, convert with that monitor's position from `hyprctl -j monitors`, and never assume the primary monitor starts at 0,0.
- **Fractional scaling: `slurp` and `hyprctl` disagree on any scaled output.** Confirmed by the verification pass, so this is a rule rather than an open question: `hyprctl` reports size after scale while `slurp` gets unscaled dimensions when fractional scale is not negotiated, which means a capture region computed from `hyprctl` width and height is wrong on any scaled output. (Same family as issue #12429 on 0.52.1, but not limited to it.) So: read `scale` from `hyprctl -j monitors`, do the arithmetic in our code, and treat `slurp` as a convenience whose output gets corrected before `grim` sees it.
- **One thing in the table above is still unverified.** The verification pass described `hyprctl` monitors as reporting logical size after scale, which reads against the table's "device pixels" row. Which unit `hyprctl -j monitors` reports decides the whole conversion, so item 3 of the checks below settles it on the real machine before anything depends on it. Until then the table is the model and that check is the truth.

## What DankMaterialShell changes

DMS is a Quickshell shell with a Go backend, and it owns more of the session than a window manager would. What that means for eva:

- **Notifications:** DMS runs the notification daemon. `notify-send` still works and lands in the shell the user already looks at. Do not install a second daemon.
- **Lock screen:** DMS has its own lock, with `dms ipc call lock isLocked` to ask. That is the primary lock gate. Fall back to logind's `LockedHint`, and if both are indeterminate, refuse input rather than assume unlocked.
- **Clipboard history:** DMS keeps a clipboard history. Anything eva copies ends up in it, so redaction has to happen before the copy, not after, and clipboard writes stay at the medium tier.
- **Idle and power:** DMS can lock or blank the displays on idle, so a long job has to check lock state before each input call, not once at the start of the run.
- **Audio and brightness:** DMS has IPC for both. Using it means the user sees the same OSD as when they press a key, which is a small thing that makes the agent feel like part of the desktop.
- **Input and capture:** unchanged. Those are Hyprland protocols, and DMS does not sit between them and the compositor.
- **Launcher:** DMS has one, so "eva" can be an entry there instead of a separate tray app.

## Version sensitivity

**eva targets Hyprland 0.55 and newer.** The dispatcher surface moved to a Lua API in 0.55: `hl.dsp.cursor.move({ x, y })`, `hl.dsp.focus({ window })`, `hl.dsp.send_shortcut({ mods, key })`. 0.54 and older used the classic table entries, and on 0.57 `hyprctl dispatch` itself takes Lua, so `hyprctl dispatch movecursor X Y` is dead on current releases. 0.57 also removed legacy config support outright, which means old `hyprland.conf` snippets do not load at all. The runner reads `hyprctl version` at startup, refuses anything below 0.55 with a message that says so, and fails loudly if the dispatcher form it knows is rejected. One file, one version check, no guessing.

## v1 support matrix

| Capability | Hyprland + DMS | Refused, or degrades to |
| --- | --- | --- |
| `screen.capture` | yes: grim, per monitor or region | a single frame only, never video |
| `window.list`, `window.activate` | yes: `hyprctl -j clients`, `hl.dsp.focus` | list only, no focus |
| `input.type` | yes: wtype, layout caveat above | clipboard paste plus a paste shortcut |
| `input.key` | yes: `send_shortcut` targeted at a window | refusal |
| `pointer.move` | yes: absolute through `hl.dsp.cursor.move` | refusal |
| `pointer.click`, `pointer.scroll` | yes: wlrctl | refusal |
| drag | no | refusal, named as not supported |
| anything while locked | never | refusal with a reason |
| clipboard | yes: wl-clipboard | refusal |

The rule behind the table: a capability that cannot be done safely on this session is refused with a message that says what to install or what to change. Silent failure is the one outcome that is not allowed.

## Audio and voice

- PipeWire is the whole audio path: `pw-record` for push to talk, `pw-play` for playback, or DMS IPC for the parts the user also controls with keys.
- Local TTS: Piper from pacman, behind the same `roles.voice` config entry as a hosted provider, so the voice is swappable without touching the UI.

## Install and update path

1. v1: `bun build --compile` binary into `~/.local/bin/eva-runner`, unit in `~/.config/systemd/user/eva-runner.service`, config in `~/.config/eva/config.ts`, state in `~/.local/state/eva`.
2. Then: a PKGBUILD that owns the unit and the config path, so `pacman -Syu` does not leave an orphaned service behind.
3. Protocol version in the handshake, so a runner older than the relay is refused with a clear message instead of half working.

## Six things to check on the real machine before M4.5 promises anything

1. `hyprctl version`, and whether `hyprctl dispatch "hl.dsp.cursor.move({x=10,y=10})"` moves the cursor. That decides the adapter.
2. `echo $XDG_SESSION_TYPE`, and whether the systemd user manager has `HYPRLAND_INSTANCE_SIGNATURE` in its environment.
3. `grim` output size against `hyprctl -j monitors` on the real scale, on one monitor and on two.
4. `dms ipc call lock isLocked` returns something sane, and `wtype` types into a native Wayland app with the keyboard layout in use.
5. `wlrctl pointer click` lands on the window under the cursor, on a throwaway window.
6. Whether `graphical-session.target` exists, which decides how the unit is started.

Those six answers are a ten minute session and they change what M4.5 can honestly claim.
