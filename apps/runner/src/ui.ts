/**
 * The local dashboard: a write-only front end for the secret store.
 *
 * It can list names and whether each one is set, write a value, and delete one.
 * It cannot read a value back, and there is no route that returns one. Every
 * write has to prove it came from this page: loopback bind, Host pinned to the
 * exact loopback address and port, Origin equal to this origin, a per-session
 * token in a header, and a JSON content type.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  ROLE_NAMES,
  checkRoleChoice,
  declaredModels,
  modelProblem,
  readRoleOverride,
  roleOverridePath,
  runtimeConfig,
  writeRoleOverride,
  type EvaConfig,
  type RoleName,
  type RoleOverride,
} from "@eva/config";
import { SECRET_NAME, SecretError, type SecretStore } from "@eva/secrets";
import { ensureBundle } from "./page-bundle";
import { PROVIDER_CATALOG, keyNameFor } from "./catalog";
import { readModelCache } from "./discovery";
import { mergeProviders, priceOf, readProviderFile, writeProviderFile } from "./providers";
import { capabilitiesOfStored, poolFor, poolReport } from "@eva/core";
import { withDiscoveredModels } from "./discovery";

export type UiOptions = {
  store: SecretStore;
  /** The config, so the switcher can list what each provider declares. */
  config: EvaConfig;
  /** Called for every role change, so the runner can put it in the audit log. */
  onRoleChange?: (change: { role: RoleName; model: string; by: string }) => void;
  /** Names worth showing even when unset, from the config. */
  expected?: string[];
  port?: number;
  token?: string;
  /** Where the page's built stylesheet lives. Tests point this at a fixture. */
  uiDir?: string;
  /**
   * The config as loaded from eva.config.ts, before the catalog and
   * `~/.eva/providers.json` are merged over it. The dashboard re-merges from
   * this, so adding a provider does not stack merges on merges.
   */
  baseConfig?: EvaConfig;
  /** `~/.eva/providers.json`. */
  providerFile?: string;
  /** `~/.eva/models.json`. */
  modelCache?: string;
  /** Injected so a test can answer /models without a network. */
  fetch?: typeof fetch;
  onWrite?: (change: { name: string; action: "set" | "delete"; surface: "ui" }) => void;
};

export type UiHandle = {
  url: string;
  token: string;
  port: number;
  stop: () => void;
};

const PAGE = `<!doctype html>
<html lang="en" class="scroll-area">
<head>
<meta charset="utf-8">
<title>eva keys</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/thread.css">
<style>
  /* The same tokens as the page, because this is the same product: one dark
     ground, hairlines instead of boxes, wide-tracked mono for anything that must
     be read exactly, violet for eva and amber for something that needs a
     decision. The scrollbar is not here: it is defined once in thread.css, which
     both surfaces load. */
  :root {
    color-scheme: dark;
    --base: #2C2C2C;
    --ink: #F3F4F4;
    --dim: #C4B8BE;
    --dimmer: #8E8288;
    --surface: #612D53;
    --wine: #853953;
    --accent-ink: #E7A6B6;
    --ok: #9AD1C0;
    --warn: #F0C48A;
    --bad: #F0A0A0;
    --hair: rgba(243, 244, 244, 0.11);
    --hair-2: rgba(243, 244, 244, 0.06);
    --mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, monospace;
    --sans: system-ui, -apple-system, "Inter", "Segoe UI", sans-serif;
  }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100%; background: var(--base); color: var(--ink); font: 400 13.5px/1.6 var(--sans); padding: 38px 24px 72px; }
  .wrap { max-width: 700px; margin: 0 auto; display: flex; flex-direction: column; gap: 34px; }
  .mark { display: flex; align-items: center; gap: 12px; font: 400 11px/1 var(--mono); letter-spacing: 0.36em; text-transform: uppercase; }
  .mark .sub { color: var(--dimmer); letter-spacing: 0.22em; }
  .mark .spacer { flex: 1 1 auto; height: 1px; background: var(--hair-2); }
  section { display: flex; flex-direction: column; gap: 12px; }
  .title { display: flex; align-items: center; gap: 10px; font: 400 9px/1 var(--mono); letter-spacing: 0.26em; text-transform: uppercase; color: var(--dim); }
  .title::after { content: ""; flex: 1 1 auto; height: 1px; background: var(--hair-2); }
  .note { margin: 0; color: var(--dim); font-size: 12.5px; max-width: 60ch; }
  .rows { border: 1px solid var(--hair-2); }
  .row { display: grid; grid-template-columns: minmax(0, 1fr) 96px 88px; align-items: center; gap: 12px; padding: 9px 12px; border-bottom: 1px solid var(--hair-2); }
  .row:last-child { border-bottom: 0; }
  .row .name { font: 400 11.5px/1.4 var(--mono); overflow: hidden; text-overflow: ellipsis; }
  .row .state { font: 400 9px/1 var(--mono); letter-spacing: 0.18em; text-transform: uppercase; }
  .row .state.set { color: var(--ok); }
  .row .state.missing { color: var(--warn); }
  .row .actions { display: flex; justify-content: flex-end; }
  .row.wide { grid-template-columns: 1fr 116px minmax(0, 1.1fr); }
  .row .meta { font: 400 10px/1.4 var(--mono); color: var(--dimmer); text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  form label.field input { width: 100%; }
  form .field { flex: 0 1 auto; }
  .empty { padding: 12px; font: 400 10px/1.5 var(--mono); letter-spacing: 0.16em; text-transform: uppercase; color: var(--dimmer); }
  form { display: flex; gap: 8px; flex-wrap: wrap; align-items: flex-end; }
  label.field { display: flex; flex-direction: column; gap: 6px; font: 400 9px/1 var(--mono); letter-spacing: 0.2em; text-transform: uppercase; color: var(--dimmer); }
  input, select { background: #333333; border: 1px solid #4A3D43; color: var(--ink); padding: 9px 10px; font: 400 11.5px/1.4 var(--mono); border-radius: 0; outline: none; }
  input:focus-visible, select:focus-visible { border-color: rgba(231, 166, 182, 0.55); }
  /* Fixed widths so a longer model name cannot reflow the row: the controls sit
     where they were before the state changed. */
  select { min-width: 16rem; max-width: 16rem; }
  input[name=name] { width: 180px; }
  input[name=value] { flex: 1 1 220px; }
  button { font: 500 10px/1 var(--mono); letter-spacing: 0.18em; text-transform: uppercase; padding: 10px 14px; background: #3A3A3A; border: 1px solid #6B5560; color: #F3F4F4; cursor: pointer; border-radius: 0; }
  button:hover { border-color: #7A6270; background: #444444; color: #FFFFFF; }
  /* The wine as a fill with cream on it, which is the one way it is legible:
     9.5:1 for cream on plum, 7.0:1 for cream on the wine itself. */
  button.primary { border-color: #853953; background: #612D53; color: #F3F4F4; }
  button.primary:hover { background: #853953; border-color: #853953; color: #FFFFFF; }
  button.small { padding: 6px 10px; font-size: 9px; letter-spacing: 0.16em; }
  button:disabled { opacity: 0.5; cursor: default; }
  .status { min-height: 1.2rem; font: 400 10.5px/1.55 var(--mono); color: var(--dim); }
  .status.bad { color: var(--warn); }
  /* The same note the page's rail uses when a role has nothing to answer with:
     a decision-shaped state gets the page's one apricot, not a red alert. */
  .problem { margin: 0; padding: 8px 10px; border-left: 2px solid rgba(240, 196, 138, 0.5); background: rgba(240, 196, 138, 0.05); font: 400 10.5px/1.55 var(--mono); color: #F5D9B4; }
  .problem[hidden] { display: none; }
</style>
</head>
<body>
<div class="wrap">
  <div class="mark">
    <span>eva</span>
    <span class="sub">keys</span>
    <span class="spacer"></span>
    <span class="sub" id="store"></span>
  </div>

  <section>
    <div class="title">names</div>
    <p class="note">Write-only. A value goes into the OS keyring and never comes back to this page. The name is what <code>eva.config.ts</code> refers to, as <code>env:NAME</code>.</p>
    <div class="rows" id="rows"></div>
    <form id="form">
      <input name="name" placeholder="NAME" autocomplete="off" spellcheck="false" required aria-label="secret name">
      <input name="value" type="password" placeholder="value" autocomplete="off" required aria-label="secret value">
      <button type="submit" class="primary">set</button>
    </form>
    <div id="status" class="status"></div>
  </section>

  <section>
    <div class="title">providers</div>
    <p class="note">The ones eva ships with need only a key, and anything else is added here. The models each one serves are asked for, not typed in.</p>
    <div class="rows" id="providers"></div>
    <form id="provider-form">
      <label class="field">name<input name="pname" placeholder="my-host" autocomplete="off" spellcheck="false" required></label>
      <label class="field">baseURL<input name="pbase" placeholder="https://api.example.com/v1" autocomplete="off" spellcheck="false" required></label>
      <label class="field">key<input name="pkey" type="password" placeholder="optional" autocomplete="off"></label>
      <button type="submit" class="primary">add</button>
      <button type="button" id="refresh-models" class="small">refresh models</button>
    </form>
    <div id="provider-status" class="status"></div>
  </section>

  <section>
    <div class="title">models</div>
    <p class="note">Which model answers, per role. It takes effect on the next message: <code>eva.config.ts</code> stays the default and comes back when the choice is cleared.</p>
    <form id="roles">
      <label class="field">chat<select name="chat"></select></label>
      <label class="field">worker<select name="worker"></select></label>
      <button type="submit" class="primary">apply</button>
    </form>
    <p class="problem" id="problem-chat" hidden></p>
    <p class="problem" id="problem-worker" hidden></p>
    <div id="role-status" class="status"></div>
    <div id="role-caps" class="status"></div>
  </section>
</div>
<script src="/app.js"></script>
</body>
</html>`;

const APP = `const token = location.hash.slice(1);
const headers = () => ({ 'x-eva-session': token, 'content-type': 'application/json' });
const status = (text, bad) => {
  const node = document.getElementById('status');
  node.textContent = text;
  node.className = bad ? 'status bad' : 'status';
};

async function load() {
  const response = await fetch('/api/secrets', { headers: { 'x-eva-session': token } });
  if (!response.ok) { status('this page needs the link printed by "eva ui"', true); return; }
  const data = await response.json();
  document.getElementById('store').textContent = data.store;
  const rows = document.getElementById('rows');
  rows.textContent = '';
  if (!data.secrets.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'no names yet';
    rows.appendChild(empty);
  }
  for (const secret of data.secrets) {
    const row = document.createElement('div');
    row.className = 'row';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = secret.name;
    const state = document.createElement('span');
    state.textContent = secret.set ? 'set' : 'missing';
    state.className = 'state ' + (secret.set ? 'set' : 'missing');
    const actions = document.createElement('span');
    actions.className = 'actions';
    if (secret.set) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'remove';
      remove.className = 'small';
      remove.onclick = async () => {
        await fetch('/api/secrets/delete', { method: 'POST', headers: headers(), body: JSON.stringify({ name: secret.name }) });
        load();
      };
      actions.appendChild(remove);
    }
    row.append(name, state, actions);
    rows.appendChild(row);
  }
}

document.getElementById('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const name = form.name.value.trim().toUpperCase();
  const value = form.value.value;
  form.value.value = '';
  const response = await fetch('/api/secrets', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ name, value }),
  });
  if (response.ok) status('saved ' + name);
  else status('refused: ' + ((await response.json()).error || response.status), true);
  load();
});

function problem(role, text) {
  const node = document.getElementById('problem-' + role);
  node.hidden = !text;
  node.textContent = text || '';
}

async function loadProviders() {
  const response = await fetch('/api/providers', { headers: { 'x-eva-session': token } });
  if (!response.ok) return;
  const data = await response.json();
  const rows = document.getElementById('providers');
  rows.textContent = '';
  for (const provider of data.providers) {
    const row = document.createElement('div');
    row.className = 'row wide';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = provider.name;
    name.title = provider.baseURL;
    const state = document.createElement('span');
    state.className = 'state ' + (provider.keySet ? 'set' : 'missing');
    state.textContent = provider.keySet ? provider.models + ' models' : 'no key';
    const meta = document.createElement('span');
    meta.className = 'meta';
    const slots = (provider.slots || []).filter((slot) => slot.name);
    meta.textContent = slots.length
      ? slots
          .map((slot) =>
            slot.state === "cooling"
              ? slot.name + " cooling " + Math.max(1, Math.round(slot.readyInMs / 1000)) + "s"
              : slot.name + " ready",
          )
          .join(" · ")
      : provider.note || provider.source;
    meta.title = provider.note || provider.source;
    row.append(name, state, meta);
    rows.appendChild(row);
  }
}

document.getElementById('provider-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const payload = {
    name: form.pname.value.trim().toLowerCase(),
    baseURL: form.pbase.value.trim(),
    key: form.pkey.value,
  };
  form.pkey.value = '';
  const line = document.getElementById('provider-status');
  const response = await fetch('/api/providers', { method: 'POST', headers: headers(), body: JSON.stringify(payload) });
  const data = await response.json().catch(() => ({}));
  line.className = response.ok ? 'status' : 'status bad';
  line.textContent = response.ok
    ? 'added ' + payload.name + (data.keySet ? ' with its key' : ', no key yet')
    : (data.error || response.status);
  if (response.ok) {
    form.reset();
    loadProviders();
    loadRoles();
    load();
  }
});

document.getElementById('refresh-models').addEventListener('click', async () => {
  const line = document.getElementById('provider-status');
  line.className = 'status';
  line.textContent = 'asking each provider what it serves...';
  const response = await fetch('/api/providers/refresh', { method: 'POST', headers: headers(), body: '{}' });
  const data = await response.json().catch(() => ({}));
  line.className = response.ok ? 'status' : 'status bad';
  line.textContent = response.ok
    ? (data.asked && data.asked.length ? 'asked ' + data.asked.join(', ') : 'asked nobody: no provider has a key yet')
    : (data.error || response.status);
  loadProviders();
  loadRoles();
});

async function loadRoles() {
  const response = await fetch('/api/roles', { headers: { 'x-eva-session': token } });
  if (!response.ok) return;
  const data = await response.json();
  const usable = (data.providers || []).filter((p) => p.keySet && p.models.length > 0);
  for (const role of ['chat', 'worker']) {
    const select = document.querySelector('select[name=' + role + ']');
    select.replaceChildren();
    const blank = document.createElement('option');
    blank.value = '';
    blank.textContent = data.active[role] ? 'current: ' + data.active[role] : 'config default';
    select.append(blank);
    for (const provider of usable) {
      for (const model of provider.models) {
        const option = document.createElement('option');
        option.value = provider.name + '|' + model;
        // A limitation is worth seeing before the message is sent, not after it
        // fails. Only what is known is shown; an unknown model gets no suffix.
        const caps = provider.capabilities?.[model];
        const marks = [];
        if (caps?.images === "no") marks.push("text only");
        else if (caps?.images === "yes") marks.push("images");
        if (caps?.tools === "no") marks.push("no tools");
        option.textContent = provider.name + '/' + model + (marks.length ? ' · ' + marks.join(', ') : '');
        if (data.active[role] === provider.name + '/' + model) option.selected = true;
        select.append(option);
      }
    }
    if (!usable.length) {
      const none = document.createElement('option');
      none.textContent = 'no provider ready';
      select.append(none);
    }
    problem(role, data.problem ? data.problem[role] : null);
  }
  // What each model can do, said in words before a message is sent rather than
  // after it fails. Only what is known is listed; an unknown model says so.
  const capsLine = document.getElementById('role-caps');
  const described = [];
  for (const provider of usable) {
    for (const model of provider.models) {
      const caps = provider.capabilities ? provider.capabilities[model] : null;
      if (!caps) continue;
      const marks = [];
      if (caps.images === 'yes') marks.push('images');
      else if (caps.images === 'no') marks.push('text only');
      if (caps.tools === 'yes') marks.push('tools');
      else if (caps.tools === 'no') marks.push('no tools');
      if (caps.streaming === 'yes') marks.push('streams');
      if (!marks.length) continue;
      described.push(provider.name + '/' + model + ' · ' + marks.join(', '));
    }
  }
  capsLine.textContent = described.join('   ·   ');
  capsLine.title = "from each provider's own model list where it publishes one, from a family map otherwise";
  const line = document.getElementById('role-status');
  line.className = data.error ? 'status bad' : 'status';
  line.textContent = data.error
    ? data.error
    : 'chat ' + (data.active.chat || 'no model') + ' · worker ' + (data.active.worker || 'no model') + ' · ' + data.overridePath;
}

document.getElementById('roles').addEventListener('submit', async (event) => {
  event.preventDefault();
  const line = document.getElementById('role-status');
  for (const role of ['chat', 'worker']) {
    const value = document.querySelector('select[name=' + role + ']').value;
    if (!value) continue;
    const parts = value.split('|');
    const response = await fetch('/api/roles', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ role, provider: parts[0], model: parts[1] }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      line.className = 'status bad';
      line.textContent = role + ': ' + (data.error || response.status);
      return;
    }
  }
  line.className = 'status';
  line.textContent = 'applied';
  await loadRoles();
});

loadProviders();
loadRoles();
load();
`;

/**
 * Whether every model a provider offers can be priced. The switcher refuses an
 * unpriced model rather than letting a spend ceiling count it as free, and this
 * is what it shows the person before they try.
 */
function priceKnownFor(config: EvaConfig, provider: string, models: string[]): boolean {
  const entry = config.providers[provider];
  const kind = entry?.kind ?? provider;
  // The stub is free by construction and a local provider never bills.
  if (kind === "stub" || !entry?.apiKey) return true;
  return models.every((model) => Boolean(priceOf(config, `${provider}/${model}`)));
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export function startUi(options: UiOptions): UiHandle {
  const token = options.token ?? randomBytes(24).toString("base64url");
  const uiDir = options.uiDir ?? new URL("../../ui/", import.meta.url).pathname;
  // The dashboard uses the page's component stylesheet, so it needs the build
  // too. Same rule as the page: build it if it is missing or stale.
  const bundle = ensureBundle(uiDir);
  const providerPath = options.providerFile ?? join(homedir(), ".eva", "providers.json");
  const modelPath = options.modelCache ?? join(homedir(), ".eva", "models.json");
  const base = options.baseConfig ?? options.config;
  // The dashboard is the place a provider is added, so its view of the config is
  // live: adding one re-merges the catalog and the file and re-asks /models.
  let config = options.config;
  let providerError: string | null = null;
  let discoveryNotes: Record<string, string> = {};
  let port = options.port ?? 7788;

  const keySet = (name: string, entry: { apiKey?: string; keys?: string[] }): boolean => {
    // A pool is set when any of its keys is: a provider with two keys and one
    // present is usable, and the row should say so rather than "no key".
    const names = entry.keys?.length
      ? entry.keys
      : entry.apiKey
        ? [entry.apiKey.slice(entry.apiKey.indexOf(":") + 1)]
        : [];
    if (names.length === 0) return true;
    return names.some((secret) => Boolean(process.env[secret]) || options.store.has(secret));
  };

  const providerRows = () => {
    const file = readProviderFile(providerPath);
    providerError = file.error ?? null;
    return Object.entries(config.providers)
      .map(([name, entry]) => ({
        name,
        kind: entry.kind ?? name,
        baseURL: entry.baseURL ?? "",
        keyName: entry.apiKey ? entry.apiKey.slice(entry.apiKey.indexOf(":") + 1) : null,
        keySet: keySet(name, entry),
        models: (entry.models ?? []).length,
        source: PROVIDER_CATALOG[name] ? "catalog" : file.file.providers[name] ? "added" : "config",
        note: discoveryNotes[name] ?? null,
        // Every key as a slot with its state. The names are secret names, never
        // values: the pool never holds one and nothing here can print one.
        slots: (entry.keys ?? []).length > 0 ? poolFor(name, entry.keys ?? []).report() : [],
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  };

  const refreshProviders = async (refresh: boolean) => {
    const file = readProviderFile(providerPath);
    providerError = file.error ?? null;
    const merged = mergeProviders(base, file.file);
    const found = await withDiscoveredModels(merged.config, {
      store: options.store,
      path: modelPath,
      refresh,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
    config = found.config;
    discoveryNotes = found.notes;
    return found;
  };
  const expected = options.expected ?? [];

  const handler = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const origin = `http://127.0.0.1:${port}`;
    const loopbackOrigin = `http://localhost:${port}`;

    // Loopback is not enough: any page in the browser can POST to it.
    if (request.method !== "GET" && request.method !== "POST") return json({ error: "method" }, 405);
    if (url.pathname === "/" || url.pathname === "/app.js" || url.pathname === "/thread.css") {
      if (request.method !== "GET") return json({ error: "method" }, 405);
      // One stylesheet for both surfaces: the dashboard gets the page's component
      // utilities and its one scrollbar definition, not a copy of them.
      const body =
        url.pathname === "/"
          ? PAGE
          : url.pathname === "/app.js"
            ? APP
            : readFileSync(`${uiDir}dist/thread.css`, "utf8");
      return new Response(body, {
        headers: {
          "content-type":
            url.pathname === "/"
              ? "text/html; charset=utf-8"
              : url.pathname === "/thread.css"
                ? "text/css; charset=utf-8"
                : "text/javascript; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'",
          "x-frame-options": "DENY",
          "referrer-policy": "no-referrer",
        },
      });
    }

    const host = request.headers.get("host") ?? "";
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return json({}, 403);

    if (request.method === "POST") {
      const requestOrigin = request.headers.get("origin");
      if (!requestOrigin) return json({}, 403);
      if (requestOrigin !== origin && requestOrigin !== loopbackOrigin) return json({}, 403);
      if (request.headers.get("x-eva-session") !== token) return json({}, 403);
      const type = request.headers.get("content-type") ?? "";
      if (!type.toLowerCase().startsWith("application/json")) return json({}, 403);
    } else if (request.headers.get("x-eva-session") !== token) {
      return json({}, 403);
    }

    if (url.pathname === "/api/providers" && request.method === "GET") {
      return json({ providers: providerRows(), error: providerError });
    }

    if (url.pathname === "/api/providers/refresh" && request.method === "POST") {
      const found = await refreshProviders(true);
      return json({ providers: providerRows(), asked: found.asked });
    }

    if (url.pathname === "/api/providers" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as
        | { name?: unknown; baseURL?: unknown; key?: unknown }
        | null;
      const name = typeof body?.name === "string" ? body.name.trim().toLowerCase() : "";
      const baseURL = typeof body?.baseURL === "string" ? body.baseURL.trim().replace(/\/$/, "") : "";
      const key = typeof body?.key === "string" ? body.key.trim() : "";
      if (!/^[a-z][a-z0-9-]*$/.test(name)) {
        return json({ error: "a provider name is lowercase letters, digits and dashes, starting with a letter" }, 400);
      }
      if (PROVIDER_CATALOG[name]) {
        return json({ error: `${name} is in the catalog already: paste its key under Names, no form needed` }, 400);
      }
      if (!/^https?:\/\/[^\s]+$/.test(baseURL)) return json({ error: "baseURL must be an http(s) URL" }, 400);
      const file = readProviderFile(providerPath);
      const next = {
        providers: {
          ...file.file.providers,
          [name]: { baseURL, kind: "openai-compatible" as const, models: file.file.providers[name]?.models ?? [] },
        },
      };
      try {
        writeProviderFile(providerPath, next);
      } catch (error: unknown) {
        return json({ error: `could not write ${providerPath}: ${(error as Error).message}` }, 500);
      }
      if (key) {
        try {
          options.store.set(keyNameFor(name), key);
        } catch (error: unknown) {
          return json({ error: `saved the provider but not the key: ${(error as Error).message}` }, 500);
        }
        options.onWrite?.({ name: keyNameFor(name), action: "set", surface: "ui" });
      }
      await refreshProviders(false);
      return json({ name, providers: providerRows(), keySet: Boolean(key) || keySet(name, { apiKey: `env:${keyNameFor(name)}` }) });
    }

    if (url.pathname === "/api/roles" && request.method === "GET") {
      const runtime = runtimeConfig(config, options.store);
      return json({
        overridePath: roleOverridePath(config),
        override: runtime.override,
        ...(runtime.error ? { error: runtime.error } : {}),
        active: Object.fromEntries(ROLE_NAMES.map((role) => [role, runtime.config.roles[role]?.model ?? null])),
        // The same sentence the page's rail shows, so the dashboard and the page
        // cannot disagree about why a role is empty.
        problem: Object.fromEntries(
          ROLE_NAMES.map((role) => [role, modelProblem(config, role, options.store)]),
        ),
        providers: Object.entries(config.providers).map(([name, entry]) => {
          const stored = readModelCache(modelPath)[name]?.caps ?? {};
          const kind = entry.kind ?? name;
          // The same answer the providers table gives: a pool is set when any of
          // its keys is, not when the single legacy name happens to exist.
          const hasKey = kind === "stub" || keySet(name, entry);
          const models = declaredModels(config, name);
          return {
            name,
            kind,
            models,
            keySet: hasKey,
            priceKnown: priceKnownFor(config, name, models),
            // What each model can do, from the provider's own metadata where it
            // published any and from the family map otherwise. Never a guess
            // dressed up as a fact: "unknown" is passed through as it is.
            capabilities: Object.fromEntries(models.map((model) => [model, capabilitiesOfStored(model, stored[model])])),
          };
        }),
      });
    }

    if (url.pathname === "/api/roles" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as
        | { role?: unknown; provider?: unknown; model?: unknown }
        | null;
      const role = typeof body?.role === "string" ? body.role.trim() : "";
      if (!ROLE_NAMES.includes(role as RoleName)) {
        return json({ error: `role must be one of ${ROLE_NAMES.join(", ")}` }, 400);
      }
      // A refusal, not a silent fallback: this is the failure that costs an hour.
      const check = checkRoleChoice(
        config,
        {
          provider: typeof body?.provider === "string" ? body.provider : "",
          model: typeof body?.model === "string" ? body.model : "",
        },
        options.store,
      );
      if (!check.ok) return json({ error: check.reason }, 400);
      // A ceiling that cannot price a model is not a ceiling: refuse the choice
      // and say where the price goes, rather than letting the run count as free.
      const chosen = check.ref;
      const chosenProvider = chosen.slice(0, chosen.indexOf("/"));
      const chosenEntry = config.providers[chosenProvider];
      const paid = (chosenEntry?.kind ?? chosenProvider) !== "stub" && Boolean(chosenEntry?.apiKey);
      if (paid && !priceOf(config, chosen)) {
        return json(
          {
            error:
              `no price line for ${chosen}, so a spend ceiling could not count it. ` +
              `Add it to subagents.prices in eva.config.ts, or choose a model that is priced`,
          },
          400,
        );
      }

      const path = roleOverridePath(config);
      const current = readRoleOverride(path).override;
      const next: RoleOverride = {
        ...current,
        [role as RoleName]: check.ref,
        updatedAt: new Date().toISOString(),
        by: "ui:keyboard",
      };
      try {
        writeRoleOverride(path, next);
      } catch (error: unknown) {
        return json({ error: `could not write ${path}: ${(error as Error).message}` }, 500);
      }
      options.onRoleChange?.({ role: role as RoleName, model: check.ref, by: "ui:keyboard" });
      return json({ role, model: check.ref, active: runtimeConfig(config, options.store).config.roles });
    }

    if (url.pathname === "/api/secrets" && request.method === "GET") {
      const names = [...new Set([...expected, ...options.store.list()])].sort();
      return json({
        store: options.store.kind,
        secrets: names.map((name) => ({ name, set: options.store.has(name) })),
      });
    }

    if (url.pathname === "/api/secrets" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as { name?: unknown; value?: unknown } | null;
      const name = typeof body?.name === "string" ? body.name.trim() : "";
      const value = typeof body?.value === "string" ? body.value : "";
      if (!SECRET_NAME.test(name)) return json({ error: "bad name" }, 400);
      if (!value) return json({ error: "empty value" }, 400);
      try {
        options.store.set(name, value);
      } catch (error: unknown) {
        if (error instanceof SecretError) return json({ error: error.message }, 400);
        return json({ error: "store failed" }, 500);
      }
      options.onWrite?.({ name, action: "set", surface: "ui" });
      return json({ name, set: true });
    }

    if (url.pathname === "/api/secrets/delete" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
      const name = typeof body?.name === "string" ? body.name.trim() : "";
      if (!SECRET_NAME.test(name)) return json({ error: "bad name" }, 400);
      options.store.delete(name);
      options.onWrite?.({ name, action: "delete", surface: "ui" });
      return json({ name, set: false });
    }

    return json({ error: "not found" }, 404);
  };

  const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: handler });
  port = server.port ?? port;
  return {
    url: `http://127.0.0.1:${port}/#${token}`,
    token,
    port,
    stop: () => server.stop(true),
  };
}
