# AGENTS.md

For an agent extending this harness. Every claim below was checked against the code as it stands on 11 December 2026, not against `PLAN.md`. Where something is not built, it says so and says where it would go.

## What eva is

A local-first agent that runs on one machine: a tool loop over an AI SDK model, a policy engine that decides what may run without asking, a SQLite memory that outlives a turn, and a loopback page that shows what is happening.

- **Runtime:** Bun + TypeScript, one workspace (`apps/*`, `packages/*`). No build step for the runner; `bun run apps/runner/src/index.ts` runs the source.
- **Surfaces:** a CLI (`chat`, `status`, `runs`, `tools`, `wakes`, `secret`), a loopback page (`page`, default port 7789), a loopback dashboard for keys and model choices (`ui`, default port 7788), and the inventory at `/inventory` on the page's port.
- **Not built:** the relay and the phone channel (M2), desktop control (M4.5), a plugin loader, an MCP client. The inventory page says the last two in one line rather than drawing an empty grid.

### The three invariants

1. **The approval gate cannot be talked past.** The tier comes from `evaluate(tool, input, policy)` in `packages/tools/src/policy.ts`, computed from the tool name and the model's literal arguments, never from anything the model says about itself. `packages/core/src/tools-bridge.ts` asks the approver *before* the tool runs and throws a refusal if the answer is no. The card is minted and signed in `apps/runner/src/page.ts` with an HMAC key the page never sees, so a page cannot approve anything it was not offered, and a card left open past its timeout denies itself.
2. **Memory and the clock outlive the turn.** Facts, messages, runs, audit rows and wakes are rows in SQLite (`packages/memory`), written as they happen rather than at shutdown. A wake is a row with a fire time and a prompt; the runner's tick loop picks it up (`packages/core/src/scheduler.ts`, `apps/runner/src/index.ts` `daemon`).
3. **The page shows the truth, not the last known good state.** Everything on screen comes from the runner's own objects through `snapshot()` and `setState()` in `apps/runner/src/page.ts`, streamed over `/events`. Nothing is optimistically rendered. The inventory (`apps/runner/src/inventory.ts`) reads the registry, the loaded config and the resolved voice object at request time, and a section that cannot read its truth prints the reason instead of rendering empty.

## Repo map

| Path | What it is |
| --- | --- |
| `PLAN.md` | **Source of truth for status.** The `## Current state` block is the only status list; the milestone sections are the reasoning behind it. |
| `VERIFICATION.md` | One row per load-bearing claim, with a verdict, the files touched and what was proven against what. Read it before believing a feature works. |
| `apps/runner/src/index.ts` | The CLI: commands, wiring, the terminal approver, the tick loop. |
| `apps/runner/src/page.ts` | The loopback page server: session token, cards, run state, `/events`, `/inventory`, static assets. |
| `apps/runner/src/inventory.ts` | The inventory page: reads the registry and config, renders server-side. |
| `apps/runner/src/ui.ts` | The dashboard: provider keys, model-per-role, key slots. |
| `apps/runner/src/{catalog.ts,providers.ts,discovery.ts}` | The provider catalog, `~/.eva/providers.json`, and `/models` discovery with its cache. |
| `packages/tools/src/{definitions.ts,policy.ts}` | The tool registry and the tier table. `evaluate` is the only place a decision is made. |
| `packages/core/src/agent.ts` | The run: prompt assembly, the SDK stream, budget, fallback, the audit trail. |
| `packages/core/src/tools-bridge.ts` | Wraps every tool with policy, approval, audit and the runner handlers. |
| `packages/core/src/{pool.ts,capabilities.ts,subagents.ts}` | Credential pools, capability detection, child agents and their caps. |
| `packages/memory`, `packages/secrets`, `packages/config` | SQLite, the keyring/encrypted-file store, and the config schema. |
| `apps/ui/page.html`, `apps/ui/app.js`, `apps/ui/style.css` | The page's chrome, its stream handling and its hand-written CSS. |
| `apps/ui/src/*.tsx`, `apps/ui/src/thread.css` | The React islands (chat column, cards, dialog) and their stylesheet. Built into `apps/ui/dist`, which is committed so a clone works, and ignored by `.gitignore` so local rebuilds do not show up as diffs. |
| `reference/` | The design documents. Useful for why, never for what exists. |

## Recipes

Each recipe names the files it touches and the test it must ship with. If you add one and the suite still passes, you have not finished.

### Add a tool

1. `packages/tools/src/definitions.ts`: the definition (`name`, `description`, zod `schema`, `run`). Add it to `TOOL_DEFINITIONS`, or nothing can call it.
2. `packages/tools/src/policy.ts`: a `case` in `evaluate` with its tier and rule. A tool with no case is **refused** with `tool.unknown`, so a new tool runs nowhere until you add one. `KNOWN_TOOLS` is derived from `TOOL_DEFINITIONS` and must stay that way; `packages/tools/test/policy.test.ts` asserts the two agree and that every name has a real verdict.
3. If it needs the database, the clock or the run tree: set `runnerExecuted: true` and add a handler in `apps/runner/src/index.ts` (the handler map) so the bridge can find it. Without a handler the bridge refuses out loud.
4. `apps/runner/src/inventory.ts`: add a probe to `PROBES` for the new name. This is a tripwire, not a formality: the inventory throws if a registered tool has no probe, so a tool that skips this makes the inventory page say the registry is unreadable rather than silently leaving the tool off the list.
5. Tests: `packages/tools/test/policy.test.ts` for the tiers and the refusals, `packages/core/test/loop.test.ts` for the loop (drive it with `modelOptions.stubScript` so no network is needed), and `apps/runner/test/inventory.test.ts` will fail until the probe exists.

### Add a provider

One file: `apps/runner/src/catalog.ts`. Never `eva.config.ts` (it carries no provider and no model list, by design and by test), and never a hand-written model id list anywhere: models come from the provider's own `/models` through `apps/runner/src/discovery.ts` and are cached in `~/.eva/models.json`.

A provider added at runtime goes into `~/.eva/providers.json` from the dashboard, with key *names* only. Tests: `apps/runner/test/{providers,discovery}.test.ts`, and the config test that asserts the shipped config carries no provider list.

### Add a page route

`apps/runner/src/page.ts`, in `handler`, after the Host check. Three things every route needs: the loopback Host check (already above you), the session token (`?t=` for anything a browser navigates to directly, the `x-eva-session` header otherwise), and a `content-security-policy` header if it serves HTML.

- A new asset goes in the `STATIC` map and in `apps/ui/`.
- A link in `apps/ui/page.html` must not point at a token-guarded route: the asset sweep in `apps/runner/test/page.test.ts` fetches every `src`/`href` in the page and fails on anything that is not 200. Give the link `href="#"` and set the real URL in `apps/ui/app.js`, where the token is known.
- Test: `apps/runner/test/page.test.ts` (it refuses without the token, serves with it) and, for anything visual, a screenshot of the running page.

### Add a wake

- The tool side is `wake.create` / `wake.list` / `wake.cancel` in `packages/tools/src/definitions.ts`, executed by the runner.
- The storage and due-time logic is `packages/memory` (wakes tables) and `packages/core/src/scheduler.ts`.
- The firing loop is the `daemon` command in `apps/runner/src/index.ts`; `wakes.tickSeconds` and `wakes.lateGraceSeconds` in `packages/config/src/index.ts` control it.
- Tests: `packages/memory/test/wakes.test.ts`, `apps/runner/test/cli.test.ts`.

### Add a capability

`packages/core/src/capabilities.ts`: `capabilitiesOf(model, metadata)` reads the provider's own `/models` metadata first, then a deliberately short family map, then answers `unknown`. `refusal()` returns a reason only when a capability is known to be absent; unknown always lets the call through, because inventing a limitation is the same class of bug as inventing a feature. Discovery caches the parsed capabilities beside the model list so the answer needs no network.

Note: `refusal()` has no caller today, because there is no image input path to guard. Tests: `packages/core/test/capabilities.test.ts`, `apps/runner/test/discovery.test.ts`.

## Rules that are not negotiable

1. **Nothing writes the files that decide the rules.** `PROTECTED_FILES` in `packages/tools/src/policy.ts` (the policy engine, the config schema, the secrets package, the sub-agent caps, `eva.config.ts`) can be read and never written, and no approval lifts it. Reason: the component that proposes a change must not be the component that decides which changes are allowed. Test: `packages/tools/test/policy.test.ts` (a write to a protected path comes back `fs.write.protected`, and a shell call touching one comes back `shell.protected`).
2. **A model cannot raise its own permissions.** The tier comes from the tool name and the literal arguments; no argument, no description and no prompt can lower it, and a child agent's cards are the parent's cards. Test: `packages/core/test/loop.test.ts` and `packages/core/test/subagents.test.ts` (a forced call at the last allowed depth is refused; a child cannot approve).
3. **No hand-maintained list where the source can be asked.** Provider models come from `/models`; the tool list comes from `TOOL_DEFINITIONS` (`KNOWN_TOOLS`, which `eva tools` prints and sub-agents narrow to, is derived from it rather than written beside it); the inventory reads both. Reason: a pasted list of model ids outlived the models themselves, and three of them had already been shut down. Tests: the config test that the shipped config has no provider or model list, `apps/runner/test/discovery.test.ts`, `apps/runner/test/inventory.test.ts`, `packages/tools/test/policy.test.ts` (the known list is the registry).
4. **Keys never land in a file.** Values live in the OS keyring, or in the encrypted-file fallback when no keyring is reachable (`packages/secrets`); `~/.eva/providers.json` holds names and order. Nothing prints a value: not the dashboard, not the inventory, not an error. Tests: `packages/secrets/test/secrets.test.ts`, `apps/runner/test/ui.test.ts` (a slot shows a state, never a value), `apps/runner/test/inventory.test.ts` (asserted against the rendered HTML).
5. **The suite passes with no key and no network.** The stub model (`packages/core/src/stub-provider.ts`) and loopback servers stand in for providers everywhere. If a test needs the internet, it is the wrong test. Run `bun test` on a machine with no keys before you push.

## Failure modes we actually hit, as rules

1. **Never hold one slot for state that arrives concurrently.** The page kept a single approval card and a single pending promise; a model step that asked for three tools fired three approvals at once, each overwrote the last, and the run waited forever on a card nobody could answer. Keep a map keyed by id, settle each on its own, and have a defined outcome for the ones left when the run ends. Test: `apps/runner/test/page.test.ts`, "all three can be allowed, and the turn still answers" (it fails on the old single-slot code).
2. **Never paste a list the source can answer.** A hand-written model list outlived its models. Ask the provider, cache the answer, and show the cache's age rather than a claim. Tests: `apps/runner/test/discovery.test.ts`.
3. **Namespace a class before it matches something else.** The page's `.tick` rule (a rotated diamond in the rail) also matched the face's SVG tick groups and drew a chevron across the middle of the head; `.grid` once hid the dialog and `.composer button` stripped a fill. Every component class is prefixed (`face-`, `msg-`) and the guard is a test. Test: `apps/ui/test/face.test.ts`.
4. **A trailing comment in `.gitignore` is part of the pattern.** `dist/   # compiled` matches nothing, so the build output was committed for weeks. Comments go on their own line. Test: `apps/runner/test/repo.test.ts`.
5. **A token-guarded route is not an asset.** A header link written as a plain `href` to a route that needs the session token turns into a failing asset the moment anything sweeps the page's links. Build the URL where the token is known. Test: the asset sweep in `apps/runner/test/page.test.ts`.

## How to verify

```bash
bun install                 # also builds apps/ui/dist (postinstall)
bun test                    # the whole suite, no key, no network
bun run typecheck           # tsc --noEmit, must be clean
bun run build:ui            # rebuild the page bundles after touching apps/ui/src
bun run apps/runner/src/index.ts page     # the page on 127.0.0.1:7789, token in the printed link
bun run apps/runner/src/index.ts ui       # the dashboard on 127.0.0.1:7788
bun run apps/runner/src/index.ts tools    # the registry the inventory also reads
bun run apps/runner/src/index.ts prove    # the proof script
```

**`VERIFICATION.md` is a verdict table, not a changelog.** Each row is one load-bearing claim: what was wrong or what was built, the files it touched, and what was actually proven against what was not. Verdicts are modifiers, not grades: `confirmed`, `confirmed, narrower`, `confirmed, wider`, `confirmed, corrected`, `confirmed, partly unverified`. A row that says "proven by screenshot in Chrome" is not a claim about Firefox. Add a row when you change something a person would rely on, and put the unproven part in it.

**A screenshot is proof only if it is of the running page.** Render the page, look at the pixels, and say which build served it. Several faults this week were invisible in the diff and obvious on screen: a stray chevron across the face, a capability line that came out empty, a two-key provider reported as keyless, headings centred inside a left-reading panel. A screenshot of a mock, a static file or a component in isolation proves the component, not the page.

**Rebuild the page bundles before you push.** `apps/ui/dist` is committed so a clone works, and the runner rebuilds it when it is stale, but a stale bundle in the repo is a page that lies about the source it was built from.
