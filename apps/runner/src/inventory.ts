/**
 * The inventory: what this eva can do, read from the running process.
 *
 * Every line here is a fact the runner can prove at request time, and the reason
 * is the two provider bugs from 11 December: a hand-written list of model ids
 * went stale, and a page that judged a two-key provider by one legacy name
 * showed it as keyless. A list that is copied from somewhere is a list that will
 * one day be a lie, so nothing here is copied: the tools come from the registry
 * the model actually calls, the providers from the config the runner actually
 * loaded, and the capabilities from the objects the page is actually using.
 *
 * When a section cannot read its truth it says so. An empty section is worse
 * than no section: it reads as "there is nothing", which is a claim.
 */
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { PROVIDER_CATALOG } from "./catalog";
import { evaluate, TOOL_DEFINITIONS, type PolicyContext } from "@eva/tools";
import { activeModel, type EvaConfig } from "@eva/config";

export type InventoryOptions = {
  config: EvaConfig;
  policy: PolicyContext;
  /** The secret store the runner opened, so "where keys live" is the real one. */
  store?: { kind: "libsecret" | "file"; has: (name: string) => boolean };
  /** What the page's voice object reports, not what the config wishes. */
  voice: { stt: boolean; tts: boolean };
  /** Where the dashboard is expected, for the link that sets keys. */
  dashboardUrl: string;
  /** The page's own URL, so the way back is one click. */
  pageUrl: string;
};

export type ToolRow = {
  name: string;
  what: string;
  /** Tier with a benign input inside the workspace. */
  inside: string;
  /** Tier with the same tool reaching outside it, or with an unknown command. */
  outside: string;
  /** Whether that outside call raises a card. */
  card: boolean;
  runner: boolean;
};

export type ProviderRow = {
  name: string;
  kind: string;
  where: string;
  key: string;
  source: string;
  models: string[];
};

export type Inventory = {
  tools: { rows: ToolRow[]; groups: Array<{ tier: string; label: string; rows: ToolRow[] }>; error?: string };
  providers: { rows: ProviderRow[]; error?: string };
  capabilities: Array<{ label: string; value: string; note?: string }>;
  plugins: { line: string; missing: string[] };
  model: string;
};

const expand = (path: string): string =>
  path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;

/**
 * A benign call and the same call reaching outside the workspace. The tier is a
 * property of the call, not of the tool: `fs.read` is low inside the workspace
 * and high outside it, so the inventory shows both rather than a single word
 * that is wrong half the time.
 */
const PROBES: Record<string, { inside: Record<string, unknown>; outside: Record<string, unknown> }> = {
  "fs.list": { inside: { path: "." }, outside: { path: "/etc" } },
  "fs.read": { inside: { path: "README.md" }, outside: { path: "/etc/hosts" } },
  "fs.write": { inside: { path: "notes/probe.md", content: "x" }, outside: { path: "/tmp/eva-probe.md", content: "x" } },
  "system.info": { inside: {}, outside: {} },
  "shell.exec": { inside: { argv: ["ls"] }, outside: { argv: ["curl", "-s", "https://example.com"] } },
  "agent.spawn": { inside: { job: "read the README and summarise it" }, outside: { job: "read the README and summarise it" } },
  "memory.remember": { inside: { text: "probe", kind: "fact" }, outside: { text: "probe", kind: "fact" } },
  "memory.forget": { inside: { text: "probe" }, outside: { text: "probe" } },
  "memory.search": { inside: { query: "probe" }, outside: { query: "probe" } },
  "wake.create": { inside: { prompt: "probe", at: new Date(Date.now() + 3_600_000).toISOString() }, outside: {} },
  "wake.list": { inside: {}, outside: {} },
  "wake.cancel": { inside: { id: "probe" }, outside: { id: "probe" } },
};

const RANK: Record<string, number> = { denied: 3, high: 2, medium: 1, low: 0 };

const GROUP_LABEL: Record<string, { label: string; note: string }> = {
  high: { label: "needs a card", note: "a call that reaches outside the workspace, or runs an unknown command, stops and asks" },
  medium: { label: "asks only if you tighten it", note: "auto at the keyboard, a card when approvals.mediumAtKeyboard is ask" },
  low: { label: "runs on its own", note: "reads inside the workspace, and memory" },
  denied: { label: "refused outright", note: "no approval can allow these" },
};

/** The first sentence, which is the one line about what the tool does. */
const firstSentence = (text: string): string => {
  const cut = text.split(/(?<=\.)\s/)[0] ?? text;
  return cut.length > 220 ? `${cut.slice(0, 217)}...` : cut;
};

const providerKeyState = (
  entry: { apiKey?: string; keys?: string[] },
  store: InventoryOptions["store"],
): string => {
  const names = entry.keys?.length
    ? entry.keys
    : entry.apiKey
      ? [entry.apiKey.slice(entry.apiKey.indexOf(":") + 1)]
      : [];
  if (names.length === 0) return "no key named";
  const states = names.map((name) => {
    if (process.env[name]) return "set (env)";
    if (store?.has(name)) return store.kind === "file" ? "set (encrypted file)" : "set (keyring)";
    return "missing";
  });
  const present = states.filter((state) => state.startsWith("set")).length;
  if (present === 0) return `missing (${names.length})`;
  return names.length === 1 ? states[0]! : `${present} of ${names.length} set`;
};

export function readInventory(options: InventoryOptions): Inventory {
  const { config, policy, store } = options;

  // Tools: the registry the model calls, priced by the same engine that decides
  // at run time. A tool with no probe is reported rather than guessed at.
  let tools: Inventory["tools"];
  try {
    const rows: ToolRow[] = TOOL_DEFINITIONS.map((definition) => {
      const probe = PROBES[definition.name];
      if (!probe) throw new Error(`no probe for ${definition.name}, so its tier is unknown`);
      const inside = evaluate(definition.name, probe.inside, policy);
      const outside = evaluate(definition.name, probe.outside, policy);
      const worst = (RANK[outside.tier] ?? 0) > (RANK[inside.tier] ?? 0) ? outside : inside;
      return {
        name: definition.name,
        what: firstSentence(definition.description),
        inside: inside.tier,
        outside: outside.tier,
        card: worst.decision === "ask",
        runner: definition.runnerExecuted === true,
      };
    });
    const groups = ["high", "medium", "low", "denied"]
      .map((tier) => ({
        tier,
        label: GROUP_LABEL[tier]!.label,
        rows: rows.filter((row) => {
          const worst = (RANK[row.outside] ?? 0) > (RANK[row.inside] ?? 0) ? row.outside : row.inside;
          return worst === tier;
        }),
      }))
      .filter((group) => group.rows.length > 0);
    tools = { rows, groups };
  } catch (error) {
    tools = { rows: [], groups: [], error: error instanceof Error ? error.message : String(error) };
  }

  // Providers: what the config loaded, what the catalog knows, and the key state
  // as the store reports it. Never a value: the store cannot print one either.
  let providers: Inventory["providers"];
  try {
    const rows: ProviderRow[] = Object.entries(config.providers)
      .map(([name, entry]) => {
        const kind = entry.kind ?? (PROVIDER_CATALOG[name] ? "catalog" : "openai-compatible");
        let where = kind;
        if (entry.baseURL) {
          try {
            where = new URL(entry.baseURL).host;
          } catch {
            where = entry.baseURL;
          }
        }
        return {
          name,
          kind,
          where,
          key: providerKeyState(entry, store),
          source: PROVIDER_CATALOG[name] ? "catalog" : "added",
          models: entry.models ?? [],
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    providers = { rows };
  } catch (error) {
    providers = { rows: [], error: error instanceof Error ? error.message : String(error) };
  }

  // Capabilities: each one read from the object in force, and `none` said plainly
  // rather than left as a blank that reads like "not checked".
  const secrets =
    store === undefined
      ? "no store was opened, so no key can be read"
      : store.kind === "file"
        ? "encrypted file, the fallback when no OS keyring is reachable"
        : "OS keyring (libsecret)";
  const capabilities: Inventory["capabilities"] = [
    {
      label: "voice in",
      value: config.voice.stt.kind === "none" ? "none" : config.voice.stt.kind,
      note:
        config.voice.stt.kind === "none"
          ? "no recogniser is configured, so the page offers no microphone"
          : `${config.voice.stt.url} · ${options.voice.stt ? "answering" : "configured, not reachable"}`,
    },
    {
      label: "voice out",
      value: config.voice.tts.kind === "none" ? "none" : config.voice.tts.kind,
      note:
        config.voice.tts.kind === "none"
          ? "nothing is spoken; answers are read, not heard"
          : `${config.voice.tts.command} · ${options.voice.tts ? "ready" : "configured, not reachable"}`,
    },
    { label: "workspace root", value: expand(config.workspaceRoot), note: "every path is resolved against this" },
    { label: "database", value: resolve(expand(config.database)), note: "runs, messages, facts and wakes" },
    { label: "secrets", value: secrets, note: "key values are read here at call time and never written to a config" },
    { label: "approvals", value: `medium at the keyboard: ${config.approvals.mediumAtKeyboard}`, note: `a card left open for ${Math.round(config.approvals.timeoutMs / 1000)}s denies itself` },
  ];

  return {
    tools,
    providers,
    capabilities,
    plugins: {
      line: "Nothing is installed. There is no plugin loader and no MCP client in eva yet.",
      missing: [
        "a plugin loader: nothing loads code from outside this repo",
        "an MCP client: no server can be attached, and none is listed",
        "a plugin directory or registry: there is nowhere for one to come from",
      ],
    },
    // The model actually in force, override included: reading the config default
    // here would print a model the runner is not using, which is the same lie as
    // a hand-written list.
    model: activeModel(config, "chat", options.store as never),
  };
}

const escape = (text: string): string =>
  text.replace(/[&<>"']/g, (char) =>
    char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : char === '"' ? "&quot;" : "&#39;",
  );

const TIER_CLASS: Record<string, string> = {
  low: "t-low",
  medium: "t-medium",
  high: "t-high",
  denied: "t-denied",
};

/** The page. Server-rendered from the data above, so nothing here can invent a row. */
export function renderInventory(data: Inventory, options: InventoryOptions): string {
  const toolGroup = (group: { tier: string; label: string; rows: ToolRow[] }) => `
      <section class="group">
        <h3 class="group-title">${escape(group.label)} <span class="group-count">${group.rows.length}</span></h3>
        <p class="group-note">${escape(GROUP_LABEL[group.tier]?.note ?? "")}</p>
        ${group.rows
          .map(
            (row) => `<div class="row tool">
          <div class="tool-name">${escape(row.name)}${row.runner ? '<span class="tag">runner</span>' : ""}</div>
          <div class="tool-what">${escape(row.what)}</div>
          <div class="tool-tiers">
            <span class="tier ${TIER_CLASS[row.inside] ?? ""}">${escape(row.inside)}<span class="tier-where"> inside</span></span>
            <span class="tier ${TIER_CLASS[row.outside] ?? ""}">${escape(row.outside)}<span class="tier-where"> outside</span></span>
          </div>
        </div>`,
          )
          .join("")}
      </section>`;

  const providerRows =
    data.providers.rows.length === 0
      ? `<p class="empty">No provider is configured, so there is nothing to answer with yet. A provider and its key are added in the dashboard, and this page reads the result of that.</p>`
      : data.providers.rows
          .map(
            (row) => `<div class="row provider">
          <div class="provider-name">${escape(row.name)}<span class="tag">${escape(row.source)}</span></div>
          <div class="provider-where">${escape(row.kind)} · ${escape(row.where)}</div>
          <div class="provider-key ${row.key.startsWith("missing") ? "is-missing" : "is-set"}">${escape(row.key)}</div>
          <div class="provider-models">${
            row.models.length === 0
              ? '<span class="dim">none discovered yet</span>'
              : row.models.slice(0, 6).map((model) => `<span class="chip">${escape(model)}</span>`).join("") +
                (row.models.length > 6 ? `<span class="dim"> +${row.models.length - 6} more</span>` : "")
          }</div>
        </div>`,
          )
          .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>eva · integrations</title>
<style>
  :root {
    --page: #2C2C2C; --panel: #232323; --raised: #333333; --plum: #462C3F;
    --ink: #F3F4F4; --muted: #B9ACB2; --dim: #8E8288; --edge: #4A3D43;
    --hair: rgba(243, 244, 244, 0.09); --accent: #E7A6B6;
    --sage: #9AD1C0; --apricot: #F0C48A; --error: #F0A0A0;
    --mono: ui-monospace, "SF Mono", "JetBrains Mono", monospace;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; background: var(--page); color: var(--ink); }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
    font-size: 13.5px; line-height: 1.6;
    padding: 0 0 64px;
  }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  header {
    display: flex; align-items: baseline; justify-content: space-between; gap: 16px;
    padding: 18px 28px 14px; border-bottom: 1px solid var(--hair);
  }
  .brand { display: flex; align-items: baseline; gap: 12px; }
  .brand b { font-family: var(--mono); font-size: 12px; letter-spacing: 0.34em; text-transform: uppercase; font-weight: 500; }
  .brand span { font-family: var(--mono); font-size: 9px; letter-spacing: 0.26em; text-transform: uppercase; color: var(--muted); }
  .head-links { display: flex; gap: 18px; font-family: var(--mono); font-size: 9.5px; letter-spacing: 0.22em; text-transform: uppercase; color: var(--muted); }
  main { max-width: 1120px; margin: 0 auto; padding: 26px 28px 0; display: flex; flex-direction: column; gap: 26px; }
  section.panel { background: var(--panel); border: 1px solid var(--hair); border-radius: 3px; padding: 18px 20px 20px; }
  .section-head { display: flex; align-items: baseline; justify-content: space-between; gap: 14px; margin-bottom: 4px; }
  h2 { margin: 0; font-family: var(--mono); font-size: 10px; font-weight: 500; letter-spacing: 0.26em; text-transform: uppercase; color: var(--ink); }
  .section-meta { font-family: var(--mono); font-size: 9px; letter-spacing: 0.18em; text-transform: uppercase; color: var(--dim); }
  .lede { margin: 6px 0 16px; color: var(--muted); max-width: 78ch; }
  .group { border-top: 1px solid var(--hair); padding-top: 14px; margin-top: 14px; }
  .group:first-of-type { border-top: 0; padding-top: 0; margin-top: 6px; }
  .group-title { margin: 0; font-family: var(--mono); font-size: 10px; font-weight: 500; letter-spacing: 0.2em; text-transform: uppercase; color: var(--accent); display: flex; align-items: center; gap: 8px; }
  .group-count { font-size: 9px; color: var(--dim); border: 1px solid var(--edge); border-radius: 2px; padding: 0 5px; }
  .group-note { margin: 4px 0 10px; font-size: 11.5px; color: var(--dim); }
  .row { display: grid; gap: 6px 16px; padding: 9px 0; border-top: 1px solid rgba(243, 244, 244, 0.05); align-items: baseline; }
  .row:first-of-type { border-top: 0; }
  .tool { grid-template-columns: 190px 1fr 210px; }
  .tool-name { font-family: var(--mono); font-size: 12px; color: var(--ink); display: flex; align-items: center; gap: 8px; }
  .tool-what { color: var(--muted); }
  .tool-tiers { display: flex; gap: 8px; justify-content: flex-end; }
  .tier { font-family: var(--mono); font-size: 9.5px; letter-spacing: 0.1em; text-transform: uppercase; padding: 1px 6px; border-radius: 2px; border: 1px solid var(--edge); color: var(--muted); white-space: nowrap; }
  .tier-where { color: var(--dim); letter-spacing: 0.04em; text-transform: none; }
  .t-low { color: var(--sage); border-color: rgba(154, 209, 192, 0.35); }
  .t-medium { color: var(--apricot); border-color: rgba(240, 196, 138, 0.35); }
  .t-high { color: var(--accent); border-color: rgba(231, 166, 182, 0.45); }
  .t-denied { color: var(--error); border-color: rgba(240, 160, 160, 0.4); }
  .tag { font-family: var(--mono); font-size: 8.5px; letter-spacing: 0.16em; text-transform: uppercase; color: var(--dim); border: 1px solid var(--edge); border-radius: 2px; padding: 0 4px; }
  .provider { grid-template-columns: 190px 1fr 190px 1fr; }
  .provider-name { font-family: var(--mono); font-size: 12px; display: flex; align-items: center; gap: 8px; }
  .provider-where { color: var(--muted); font-family: var(--mono); font-size: 11.5px; }
  .provider-key { font-family: var(--mono); font-size: 10px; letter-spacing: 0.06em; }
  .is-set { color: var(--sage); }
  .is-missing { color: var(--apricot); }
  .chip { font-family: var(--mono); font-size: 10.5px; color: var(--ink); background: var(--raised); border: 1px solid var(--hair); border-radius: 2px; padding: 1px 6px; margin-right: 6px; white-space: nowrap; }
  .dim { color: var(--dim); }
  .facts { display: grid; grid-template-columns: 190px 1fr; gap: 0 16px; }
  .fact { display: contents; }
  .fact dt { padding: 9px 0; border-top: 1px solid rgba(243, 244, 244, 0.05); font-family: var(--mono); font-size: 9.5px; letter-spacing: 0.18em; text-transform: uppercase; color: var(--muted); }
  .fact dd { margin: 0; padding: 9px 0; border-top: 1px solid rgba(243, 244, 244, 0.05); }
  .fact dd b { font-weight: 500; font-family: var(--mono); font-size: 12px; }
  .fact dd span { display: block; color: var(--dim); font-size: 11.5px; }
  .empty { margin: 0; color: var(--muted); }
  .fault { margin: 0; color: var(--error); font-family: var(--mono); font-size: 11.5px; }
  ul.missing { margin: 10px 0 0; padding-left: 18px; color: var(--muted); }
  ul.missing li { margin: 4px 0; }
  footer { max-width: 1120px; margin: 26px auto 0; padding: 0 28px; font-family: var(--mono); font-size: 9px; letter-spacing: 0.2em; text-transform: uppercase; color: var(--dim); }
  @media (max-width: 860px) {
    .tool, .provider { grid-template-columns: 1fr; }
    .tool-tiers { justify-content: flex-start; }
    .facts { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
<header>
  <div class="brand"><b>eva</b><span>integrations · tools · plugins</span></div>
  <div class="head-links">
    <a href="${escape(options.pageUrl)}">conversation</a>
    <a href="${escape(options.dashboardUrl)}" target="_blank" rel="noreferrer">dashboard</a>
  </div>
</header>
<main>

  <section class="panel">
    <div class="section-head">
      <h2>tools</h2>
      <span class="section-meta">${data.tools.error ? "unreadable" : `${data.tools.rows.length} in the registry`}</span>
    </div>
    <p class="lede">The registry the model calls, priced by the same engine that decides at run time. The tier is a property of the call: <b>inside</b> is a benign call in the workspace, <b>outside</b> is the same tool reaching past it or running a command that is not on the allowlist.</p>
    ${data.tools.error ? `<p class="fault">Could not read the registry: ${escape(data.tools.error)}</p>` : data.tools.groups.map(toolGroup).join("")}
  </section>

  <section class="panel">
    <div class="section-head">
      <h2>providers</h2>
      <span class="section-meta">${
        data.providers.error
          ? "unreadable"
          : `${data.providers.rows.filter((row) => row.source === "added").length} added · ${
              data.providers.rows.filter((row) => row.source === "catalog").length
            } in the catalog`
      }</span>
    </div>
    <p class="lede">What the runner loaded, including the catalog entries it carries whether or not they are used. Keys are never shown, only their state, and a key is set in the <a href="${escape(options.dashboardUrl)}" target="_blank" rel="noreferrer">dashboard</a> rather than here.</p>
    ${data.providers.error ? `<p class="fault">Could not read the providers: ${escape(data.providers.error)}</p>` : providerRows}
  </section>

  <section class="panel">
    <div class="section-head">
      <h2>configured capabilities</h2>
      <span class="section-meta">read from the running process</span>
    </div>
    <dl class="facts">
      ${data.capabilities
        .map(
          (fact) => `<div class="fact"><dt>${escape(fact.label)}</dt><dd><b>${escape(fact.value)}</b>${
            fact.note ? `<span>${escape(fact.note)}</span>` : ""
          }</dd></div>`,
        )
        .join("")}
    </dl>
  </section>

  <section class="panel">
    <div class="section-head">
      <h2>plugins &amp; mcp</h2>
      <span class="section-meta">not built</span>
    </div>
    <p class="lede">${escape(data.plugins.line)}</p>
    <ul class="missing">
      ${data.plugins.missing.map((item) => `<li>${escape(item)}</li>`).join("")}
    </ul>
  </section>

</main>
<footer>model in force · ${escape(data.model)}</footer>
</body>
</html>`;
}
