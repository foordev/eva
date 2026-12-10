# Verification record

Every load-bearing claim in this plan, checked against a primary source by someone who did not write it. The plan is the input; the verdicts are the output. This file records what the check actually returned, so a claim is only `confirmed` here because the pass said so.

Status: register prepared 10 December 2026. Verdicts pending the independent pass.

**Verdict values:** `confirmed`, `wrong`, `cannot verify`, and `pending` while the pass has not returned. A claim that holds but weaker than the plan states it is recorded as `confirmed` with the gap spelled out in Notes, and the plan gets edited to match.

## The register

| # | Claim as the plan states it | Written in | Primary source | Verdict | Notes |
| --- | --- | --- | --- | --- | --- |
| 1 | `createMCPClient` is the AI SDK's MCP client, imported from `@ai-sdk/mcp`, with `http` and `sse` transports, an `authProvider` of type `OAuthClientProvider`, and elicitation support | reference/01, reference/07 | https://ai-sdk.dev/docs/reference/ai-sdk-core/create-mcp-client | pending | |
| 2 | Tools take an `inputSchema`, a model can be named as a `provider/model` string, and the loop is bounded with `stopWhen: isStepCount(n)` | reference/01 | https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling | pending | |
| 3 | The AI SDK runs on Bun, and Bun is listed as a supported package manager | PLAN 3, reference/01 | https://github.com/vercel/ai/pull/7759 | pending | |
| 4 | The SDK's DNS-pinned fetch transport does not run on Bun | reference/01, reference/02 | https://github.com/vercel/ai/pull/25430 | pending | |
| 5 | Fetch errors under Bun were not classified as retryable by the SDK | reference/01 | https://github.com/vercel/ai/issues/12042 | pending | |
| 6 | Bun has a native PTY (`Bun.spawn` with a `terminal` option, and `Bun.Terminal`), so no node-pty is needed | reference/01, reference/06 | https://bun.com/docs/runtime/child-process | pending | |
| 7 | Bun workspaces are declared in the root `package.json` with `bun.lock` committed | reference/01 | https://bun.com/docs/install/workspaces | pending | |
| 8 | Google Workspace MCP servers are official and generally available for Gmail, Drive, Docs, Sheets, Slides, Calendar, Chat, Tasks and People, at `*mcp.googleapis.com/mcp/v1` | PLAN 5, reference/07 | https://developers.google.com/workspace/guides/configure-mcp-servers | pending | |
| 9 | A Google personal-mode OAuth client needs no app verification and no consent-screen setup, and requires the "AI-powered agent" flag | PLAN 5, reference/07 | https://developers.google.com/workspace/guides/configure-mcp-servers | pending | |
| 10 | A web-application OAuth client must request `access_type=offline` or no refresh token arrives, which produces hourly sign-in prompts | reference/07 | https://developers.google.com/workspace/guides/configure-mcp-servers | pending | |
| 11 | Google's `/mcp/v1` requires MCP form elicitation, `/mcp/v1self` is the limited fallback, and a missing capability returns `MissingRequiredClientCapability` | reference/07 | https://developers.google.com/workspace/guides/mcp-elicitation | pending | |
| 12 | Notion's hosted server is `https://mcp.notion.com/mcp`, Streamable HTTP, OAuth 2.0 with PKCE and dynamic client registration, with `/sse` deprecated | PLAN 5, reference/07 | https://developers.notion.com/guides/mcp/build-mcp-client | pending | |
| 13 | Slack's MCP server is official at `https://mcp.slack.com`, has no SSE and no dynamic client registration, and needs a registered app with a fixed app ID, confidential OAuth and admin approval | reference/07 | https://docs.slack.dev/ai/slack-mcp-server/ | pending | |
| 14 | Hyprland implements `zwp_virtual_keyboard_manager_v1` and `zwlr_virtual_pointer_manager_v1`, plus wlr-screencopy and foreign-toplevel management | PLAN 7, reference/06 | https://github.com/hyprwm/Hyprland/tree/main/protocols | pending | |
| 15 | Hyprland's dispatchers are a Lua API (`hl.dsp.cursor.move`, `hl.dsp.send_shortcut`, `hl.dsp.focus`), and older releases use `hyprctl dispatch movecursor X Y` | reference/06 | https://wiki.hypr.land/0.57.0/configuring/core/dispatchers/ | pending | |
| 16 | `hyprctl` reports monitors in device pixels with a scale and layout position, and clients and the cursor in layout units | reference/06 | https://github.com/hyprwm/Hyprland/blob/main/docs/hyprctl.1.rst | pending | |
| 17 | `wtype` types on Hyprland through the virtual keyboard, and does not reliably trigger compositor keybinds | reference/06 | https://github.com/hyprwm/Hyprland/discussions/9941 | pending | |
| 18 | `wlrctl` provides pointer click, move and scroll plus keyboard typing through wlroots protocols, and is packaged in the AUR | reference/06 | https://www.gsp.com/cgi-bin/man.cgi?topic=wlrctl and https://aur.archlinux.org/packages/wlrctl | pending | |
| 19 | `grim` takes layout-unit geometry for `-g`, scales during capture with `-s`, and truncates output sizes; `slurp` picks a region | reference/06 | https://sr.ht/~emersion/grim/ and https://github.com/emersion/slurp | pending | |
| 20 | Hyprland does not apply fractional scaling to logical monitor size, which affects region tools | reference/06 | https://github.com/hyprwm/Hyprland/discussions/12429 | pending | |
| 21 | `libsecret` provides `secret-tool` and needs a running Secret Service, which `gnome-keyring` provides | PLAN 5, reference/02, reference/07 | https://wiki.archlinux.org/title/GNOME/Keyring | pending | |
| 22 | DankMaterialShell has its own lock screen with `dms ipc call lock isLocked`, and owns notifications, clipboard history and idle handling | reference/06 | https://danklinux.com/docs/dankmaterialshell/overview/ and https://duxlabs.dev/docs/1.6/dankmaterialshell/keybinds-ipc | pending | |
| 23 | The reference reel is 10 seconds from Reznikov Engineering, with one spoken line ("I'm here, Ruben") and the Kalmax wordmark | reference/05 | the reel: https://www.facebook.com/share/r/1QfMj8EyrY/ (downloaded copy, sampled frames and audio transcript) | pending | |

## Out of scope for this pass

Product decisions, effort estimates, cost guesses and anything else that no URL can settle. Those are judgements, not claims, and they belong in `reference/04-open-questions.md`.

## Reconciliation log

Filled as verdicts land. A `wrong` or a weakened claim gets fixed in PLAN.md or the reference doc it came from, not only noted here.

| Date | Verdict | Claim | Files changed | What changed |
| --- | --- | --- | --- | --- |
| | | | | |
