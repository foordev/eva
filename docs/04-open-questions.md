# Open questions

Each one changes the code, so they get answered before scaffolding. My default is listed so nothing blocks if the answer is "whatever you think".

## 1. Which OS is the laptop?

Windows 11, macOS, or Linux? It decides the shell (`powershell` vs `zsh`), the sandbox (Job Objects vs `sandbox-exec` vs bubblewrap), the keychain API, and the screenshot and app-launch tools.

**Default if unanswered: Windows 11**, since that is the machine I write from. Everything above the tool layer is portable, so this is a two-day cost if it turns out wrong, not a rewrite.

## 2. Desktop shell: Electron or Tauri?

Electron is TypeScript only and I already write TypeScript; it ships a 100 MB runtime. Tauri is a small Rust-backed shell with a smaller binary and a harder build.

**Default: Electron for v1.** Revisit Tauri when the app stops changing weekly.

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
