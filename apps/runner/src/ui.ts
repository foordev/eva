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
import {
  ROLE_NAMES,
  checkRoleChoice,
  declaredModels,
  readRoleOverride,
  roleOverridePath,
  runtimeConfig,
  writeRoleOverride,
  type EvaConfig,
  type RoleName,
  type RoleOverride,
} from "@eva/config";
import { SECRET_NAME, SecretError, type SecretStore } from "@eva/secrets";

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
  onWrite?: (change: { name: string; action: "set" | "delete"; surface: "ui" }) => void;
};

export type UiHandle = {
  url: string;
  token: string;
  port: number;
  stop: () => void;
};

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>eva keys</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: dark; }
  /* The same scrollbar as the chat page: thin, violet, no track. */
  html { scrollbar-width: thin; scrollbar-color: rgba(139, 123, 255, 0.35) #0b0d10; }
  html::-webkit-scrollbar { width: 6px; height: 6px; }
  html::-webkit-scrollbar-track { background: #0b0d10; }
  html::-webkit-scrollbar-thumb { background: rgba(139, 123, 255, 0.3); border-radius: 3px; }
  html::-webkit-scrollbar-thumb:hover { background: rgba(139, 123, 255, 0.5); }
  body { font: 15px/1.5 system-ui, sans-serif; background: #0b0d10; color: #e8ecf1; margin: 0; padding: 3rem 1.5rem; }
  main { max-width: 34rem; margin: 0 auto; }
  h1 { font-size: 1.1rem; font-weight: 600; letter-spacing: .02em; margin: 0 0 .25rem; }
  p.note { color: #98a2b3; margin: 0 0 2rem; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 2rem; }
  td, th { text-align: left; padding: .5rem 0; border-bottom: 1px solid #1d222a; font-size: .9rem; }
  th { color: #98a2b3; font-weight: 500; }
  .set { color: #4ade80; }
  .missing { color: #fbbf24; }
  form { display: flex; gap: .5rem; flex-wrap: wrap; }
  form.roles { align-items: end; }
  form.roles label { display: flex; flex-direction: column; gap: .3rem; font-size: .8rem; color: #98a2b3; }
  select { background: #12161c; border: 1px solid #242b35; color: #e8ecf1; padding: .45rem .5rem; border-radius: 6px; font: inherit; min-width: 16rem; }
  input { background: #12161c; border: 1px solid #242b35; color: inherit; padding: .5rem .6rem; border-radius: 6px; font: inherit; }
  input[name=name] { width: 12rem; }
  input[name=value] { flex: 1 1 14rem; }
  button { background: #1f6feb; color: #fff; border: 0; padding: .5rem .9rem; border-radius: 6px; font: inherit; cursor: pointer; }
  button.plain { background: #1b2028; color: #cbd5e1; }
  #status { min-height: 1.4rem; color: #98a2b3; margin-top: 1rem; font-size: .85rem; }
</style>
</head>
<body>
<main>
  <h1>Keys</h1>
  <p class="note">Write-only. A value goes into the OS keyring and never comes back to this page.</p>
  <table>
    <thead><tr><th>name</th><th>state</th><th></th></tr></thead>
    <tbody id="rows"></tbody>
  </table>
  <form id="form">
    <input name="name" placeholder="NAME" autocomplete="off" spellcheck="false" required>
    <input name="value" type="password" placeholder="value" autocomplete="off" required>
    <button type="submit">Set</button>
  </form>
  <div id="status"></div>

  <h1 style="margin-top:3rem">Models</h1>
  <p class="note">Which model answers, per role. Takes effect on the next message; eva.config.ts stays the default and comes back if the choice is cleared.</p>
  <form id="roles" class="roles">
    <label>chat <select name="chat"></select></label>
    <label>worker <select name="worker"></select></label>
    <button type="submit">Apply</button>
  </form>
  <div id="role-status"></div>
</main>
<script src="/app.js"></script>
</body>
</html>`;

const APP = `const token = location.hash.slice(1);
const headers = () => ({ 'x-eva-session': token, 'content-type': 'application/json' });
const status = (text) => { document.getElementById('status').textContent = text; };

async function load() {
  const response = await fetch('/api/secrets', { headers: { 'x-eva-session': token } });
  if (!response.ok) { status('this page needs the link printed by "eva ui"'); return; }
  const data = await response.json();
  const rows = document.getElementById('rows');
  rows.textContent = '';
  for (const secret of data.secrets) {
    const tr = document.createElement('tr');
    const name = document.createElement('td');
    name.textContent = secret.name;
    const state = document.createElement('td');
    state.textContent = secret.set ? 'set' : 'missing';
    state.className = secret.set ? 'set' : 'missing';
    const actions = document.createElement('td');
    if (secret.set) {
      const remove = document.createElement('button');
      remove.textContent = 'Remove';
      remove.className = 'plain';
      remove.onclick = async () => {
        await fetch('/api/secrets/delete', { method: 'POST', headers: headers(), body: JSON.stringify({ name: secret.name }) });
        load();
      };
      actions.appendChild(remove);
    }
    tr.append(name, state, actions);
    rows.appendChild(tr);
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
  status(response.ok ? 'saved ' + name : 'refused: ' + ((await response.json()).error || response.status));
  load();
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
        option.textContent = provider.name + '/' + model;
        if (data.active[role] === provider.name + '/' + model) option.selected = true;
        select.append(option);
      }
    }
    if (!usable.length) {
      const none = document.createElement('option');
      none.textContent = 'no provider with a key and a declared model';
      select.append(none);
    }
  }
  const status = document.getElementById('role-status');
  status.textContent = data.error
    ? data.error
    : 'chat ' + (data.active.chat || '-') + ' · worker ' + (data.active.worker || '-') + ' · override ' + data.overridePath;
}

document.getElementById('roles').addEventListener('submit', async (event) => {
  event.preventDefault();
  const status = document.getElementById('role-status');
  for (const role of ['chat', 'worker']) {
    const value = document.querySelector('select[name=' + role + ']').value;
    if (!value) continue;
    const [provider, model] = value.split('|');
    const response = await fetch('/api/roles', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ role, provider, model }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      status.textContent = role + ': ' + (data.error || response.status);
      return;
    }
  }
  status.textContent = 'applied';
  await loadRoles();
});

loadRoles();
load();
`;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export function startUi(options: UiOptions): UiHandle {
  const token = options.token ?? randomBytes(24).toString("base64url");
  let port = options.port ?? 7788;
  const expected = options.expected ?? [];

  const handler = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const origin = `http://127.0.0.1:${port}`;
    const loopbackOrigin = `http://localhost:${port}`;

    // Loopback is not enough: any page in the browser can POST to it.
    if (request.method !== "GET" && request.method !== "POST") return json({ error: "method" }, 405);
    if (url.pathname === "/" || url.pathname === "/app.js") {
      if (request.method !== "GET") return json({ error: "method" }, 405);
      const body = url.pathname === "/" ? PAGE : APP;
      return new Response(body, {
        headers: {
          "content-type": url.pathname === "/" ? "text/html; charset=utf-8" : "text/javascript; charset=utf-8",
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

    if (url.pathname === "/api/roles" && request.method === "GET") {
      const runtime = runtimeConfig(options.config, options.store);
      return json({
        overridePath: roleOverridePath(options.config),
        override: runtime.override,
        ...(runtime.error ? { error: runtime.error } : {}),
        active: Object.fromEntries(ROLE_NAMES.map((role) => [role, runtime.config.roles[role]?.model ?? null])),
        providers: Object.entries(options.config.providers).map(([name, entry]) => {
          const kind = entry.kind ?? name;
          const secretName = entry.apiKey ? entry.apiKey.slice(entry.apiKey.indexOf(":") + 1) : null;
          const keySet =
            kind === "stub" ||
            !secretName ||
            Boolean(process.env[secretName]) ||
            options.store.has(secretName);
          return { name, kind, models: declaredModels(options.config, name), keySet };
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
        options.config,
        {
          provider: typeof body?.provider === "string" ? body.provider : "",
          model: typeof body?.model === "string" ? body.model : "",
        },
        options.store,
      );
      if (!check.ok) return json({ error: check.reason }, 400);

      const path = roleOverridePath(options.config);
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
      return json({ role, model: check.ref, active: runtimeConfig(options.config, options.store).config.roles });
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
