# Quickstart on CachyOS

CachyOS is Arch, so this is the Arch path: `pacman`, the repo, and Bun. Everything
below was run from a clean clone on 11 December 2026 and the outputs quoted are
the ones it printed.

## 1. Packages

```bash
sudo pacman -Syu --needed git bun
```

`bun` is in the Arch `extra` repo at 1.4.5 (archlinux.org package search, 11 December 2026), which is the version this is built and tested on. Nothing else is required to run the page.

Optional, and only when the matching feature matters:

```bash
sudo pacman -S --needed ffmpeg        # voice: turns the recorded clip into the wav a recogniser wants
sudo pacman -S --needed gnome-keyring # the OS keyring for keys; without it eva uses an encrypted file and says so
```

## 2. Clone and install

```bash
git clone https://github.com/foordev/eva.git
cd eva
bun install
bun run build:ui
```

**After every pull: `bun install`.** That is the whole step: it builds the
page's bundles as a postinstall, and the build output is not tracked in the repo.
`eva page` also checks before it serves, rebuilds the bundles itself when they
are missing or older than the page sources, and refuses with one line and the
command if that build fails. A stale bundle cannot pass for a working one, and a
page whose scripts did not load says so instead of showing an empty conversation.

If you cloned before 11 December 2026, run `git pull` first: the shipped config named model ids that no longer exist (DeepSeek's old chat name, Anthropic 4.x, OpenAI 5.x), and following it is a dead end.

The repo is private. If git asks for a username and password, either log in once with `gh auth login`, or paste a personal access token as the password. Cloning needs nothing else: there is no `.env` to write, no database to create and no migration to run. The first command creates `~/eva-workspace`, `~/.eva/eva.db` and `~/.eva/knowledge`.

## 3. Check it found what it should

```bash
bun run apps/runner/src/index.ts status
```

What it prints on a fresh box, trimmed:

```
workspace  /home/you/eva-workspace
database   ./.eva/eva.db
roles      chat, worker
chat model stub/echo fallback: none
secrets    /home/you/.eva/secrets.enc
memory     0 facts, knowledge in /home/you/.eva/knowledge
wakes      0 pending
providers
  anthropic    anthropic          anthropic key missing
  openai       openai             openai key missing
runtime    bun 1.4.5 on linux/x64
```

`stub/echo` is correct before a key exists: it is a real model object with a fixed script, so the loop, the tools, the approval tiers and the audit trail all work with no network.

## 4. The page

```bash
bun run apps/runner/src/index.ts page
```

It prints one line with the link:

```
eva page  http://127.0.0.1:7789/#<one-time token>
```

Open that link. You should see the dark page with the violet orb breathing in the middle, `IDLE` under it, an empty runs rail on the left, telemetry on the right, and a text box at the bottom. Type `ls` and press Enter: it answers, and a run appears in the left rail. The link is loopback only and the token is in the fragment, so it never reaches a log; a page opened without it is refused.

## 5. A provider key

Either paste it into the dashboard:

```bash
bun run apps/runner/src/index.ts ui
```

which prints `dashboard  http://127.0.0.1:7788/#<token>`; open it, type the key name (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, ...) and the value, and press Set. The value goes into the keyring or the encrypted file and never comes back to the page.

Or set it from the shell, which is the same thing without a browser:

```bash
read -rs KEY; printf %s "$KEY" | bun run apps/runner/src/index.ts secret set OPENAI_API_KEY
```

Then point the chat role at a real model. One edit in `eva.config.ts`:

```ts
roles: {
  chat: { model: "anthropic/claude-sonnet-5-5", fallback: ["openai/gpt-6.2-sol"] },
  worker: { model: "deepseek/deepseek-flash" },
},
```

The model ids that exist today, checked on the providers' own pages on 11 December 2026: Anthropic `claude-sonnet-5-5`, `claude-opus-5-5`, `claude-haiku-5-5`; OpenAI `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6-luna`; DeepSeek `deepseek-flash`, `deepseek-v4-pro`. A role is written `provider/model-id`, and the provider entry needs `kind: "openai-compatible"`, a `baseURL` and an `apiKey` reference.

**Restart after editing.** The config is read once, when the process starts, so an edit changes nothing until you stop the page (or the chat) and start it again. That is the single most common "I changed it and nothing happened": the terminal shows the new model and the page in the browser still answers with the stub.

`bun run apps/runner/src/index.ts status` should now say `key set (keyring)` or `key set (file)` for that provider, and `egress` should list the host it may reach.

**Switching models later, without a restart.** With `eva ui` open, the Models section lists every provider that has a key and the models it declares, one choice for the chat role and one for the worker. Applying one writes `~/.eva/roles.json` and the next message uses it; `eva.config.ts` stays the default, and clearing the choice goes back to it. A model the provider does not declare is refused there rather than failing later.

## 6. What does not work without a key

- Any real answer. `eva chat` and the page work, but the model is the stub: it lists files when you say "list files" and otherwise repeats what it heard. That is enough to see the interface, the approval cards and the audit trail, and not enough to judge the answers.
- Nothing else. Memory, wakes, the page, the dashboard, the tests and the type check all work with no key and no network.

## 7. If something goes wrong

**`bun: command not found`.** The pacman line did not run, or it ran in another shell. `bun --version` should print 1.4.5.

**`config error: Could not load a config at /home/you/eva.config.ts`.** You are not in the repo root. The config is resolved from the current directory, so `cd ~/eva` first.

**`eva failed: Failed to start server. Is port 7789 in use?`** Something else has the port. `bun run apps/runner/src/index.ts page 7791` for the page, `bun run apps/runner/src/index.ts ui --port=7790` for the dashboard.

**`git clone` asks for a password and rejects it.** GitHub no longer accepts an account password over HTTPS. Use `gh auth login`, or a personal access token as the password.

**The page answers with "stub model (echo) heard: ..." after you set a real model.** The page is still running the config it loaded at startup. Stop it and start it again, then use the new link it prints.

**`eva page: the page's bundles are stale`** or **`... are not built`**, with a line after it about the build failing: `eva page` tried to rebuild them and could not, and the last line says what the build said. `bun run build:ui` on its own prints the full error; the usual causes are a missing `node_modules` (`bun install`) or no network for the one-time Tailwind CLI download.

**`secrets  /home/you/.eva/secrets.enc`** instead of a keyring path: there is no Secret Service running (common on a plain Hyprland session). Keys are encrypted in that file, which is the documented fallback rather than a failure. Install `gnome-keyring` and start it if you want them in the session keyring instead.
