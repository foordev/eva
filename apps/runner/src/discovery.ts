/**
 * What a provider actually offers, asked rather than written down.
 *
 * A hand-maintained model list was the cause of two of the provider bugs: a
 * block with no models offered nothing in the switcher, and a list that drifted
 * offered ids the provider had retired. So the list comes from the provider's
 * own `GET /models`, is cached, and is refreshed when the dashboard asks or when
 * the cache is old.
 *
 * Nothing here is required for eva to run. No key means no call; a failed call
 * falls back to the cache, then to whatever the entry declared, and says which
 * of those it used. The fetch is injectable so the tests run with no network.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { EvaConfig, ProviderConfig } from "@eva/config";
import { resolveKeyRef, type SecretStore } from "@eva/secrets";
import { transportFor } from "@eva/core";

export type Discovered = { at: string; models: string[] };
export type ModelCache = Record<string, Discovered>;

export type DiscoveryOptions = {
  store?: SecretStore;
  /** Where the cache lives. */
  path: string;
  /** Hours a cached list stays good. */
  ttlHours?: number;
  /** Force a call even when the cache is fresh. */
  refresh?: boolean;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
};

export type DiscoveryResult = {
  config: EvaConfig;
  /** One line per provider that could not be asked, for the dashboard to show. */
  notes: Record<string, string>;
  /** Which providers were actually called. */
  asked: string[];
};

export function readModelCache(path: string): ModelCache {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as ModelCache;
    const cache: ModelCache = {};
    for (const [name, entry] of Object.entries(parsed)) {
      if (typeof entry?.at === "string" && Array.isArray(entry.models)) {
        cache[name] = { at: entry.at, models: entry.models.filter((id) => typeof id === "string") };
      }
    }
    return cache;
  } catch {
    return {};
  }
}

export function writeModelCache(path: string, cache: ModelCache): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(cache, null, 2)}\n`, "utf8");
  renameSync(temporary, path);
}

const idsFrom = (body: unknown): string[] => {
  const list = (body as { data?: unknown; models?: unknown })?.data ?? (body as { models?: unknown })?.models;
  if (!Array.isArray(list)) return [];
  const ids: string[] = [];
  for (const item of list) {
    if (typeof item === "string") ids.push(item);
    else if (item && typeof item === "object") {
      const id = (item as { id?: unknown; name?: unknown }).id ?? (item as { name?: unknown }).name;
      if (typeof id === "string") ids.push(id);
    }
  }
  return [...new Set(ids)].sort();
};

/** Ask one provider what it serves. Throws with the reason it could not. */
export async function discoverModels(
  name: string,
  entry: ProviderConfig,
  options: Pick<DiscoveryOptions, "store" | "fetch" | "timeoutMs"> = {},
): Promise<string[]> {
  const base = (entry.baseURL ?? "").replace(/\/$/, "");
  if (!base) throw new Error(`${name} has no baseURL`);
  const headers: Record<string, string> = { accept: "application/json" };
  // A provider with several keys is asked through its pool, so a throttled key
  // is rotated out of the way here too, not only on the model call. The pool
  // sets the auth header per slot, so the single-key path must not also run.
  const pooled = transportFor(
    name,
    { ...(entry.keys ? { keys: entry.keys } : {}), ...(entry.kind ? { kind: entry.kind } : {}) },
    (secret) => resolveKeyRef(`env:${secret}`, `${name} ${secret}`, options.store) ?? "",
    { ...(options.store ? { store: options.store } : {}), ...(options.fetch ? { fetch: options.fetch } : {}) },
  );
  if (!pooled && entry.apiKey) {
    headers.authorization = `Bearer ${resolveKeyRef(entry.apiKey, `${name} apiKey`, options.store)}`;
  }
  const call = pooled ?? options.fetch ?? fetch;
  const response = await call(`${base}/models`, {
    headers,
    signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
  });
  if (!response.ok) {
    throw new Error(`${name} answered ${response.status} on /models`);
  }
  const ids = idsFrom(await response.json().catch(() => null));
  if (ids.length === 0) throw new Error(`${name} returned no models`);
  return ids;
};

const hasKey = (entry: ProviderConfig, store?: SecretStore): boolean => {
  const names = entry.keys?.length
    ? entry.keys
    : entry.apiKey
      ? [entry.apiKey.slice(entry.apiKey.indexOf(":") + 1)]
      : [];
  if (names.length === 0) return true; // a local provider needs none
  return names.some((name) => Boolean(process.env[name]) || (store?.has(name) ?? false));
};

/**
 * Fill every provider's `models` from discovery, the cache, or what it declared.
 * The returned config is the one the rest of eva uses, so the switcher, the
 * validator and the egress list all see the same ids.
 */
export async function withDiscoveredModels(config: EvaConfig, options: DiscoveryOptions): Promise<DiscoveryResult> {
  const ttlMs = (options.ttlHours ?? 24) * 3_600_000;
  const now = options.now ?? Date.now;
  const cache = readModelCache(options.path);
  const notes: Record<string, string> = {};
  const asked: string[] = [];
  const providers: Record<string, ProviderConfig> = {};
  let cacheChanged = false;

  for (const [name, entry] of Object.entries(config.providers)) {
    const declared = entry.models ?? [];
    if (!hasKey(entry, options.store)) {
      providers[name] = { ...entry, models: declared };
      continue;
    }
    const cached = cache[name];
    const fresh = cached && now() - Date.parse(cached.at) < ttlMs;
    if (fresh && !options.refresh) {
      providers[name] = { ...entry, models: cached.models };
      continue;
    }
    asked.push(name);
    try {
      const models = await discoverModels(name, entry, options);
      cache[name] = { at: new Date(now()).toISOString(), models };
      cacheChanged = true;
      providers[name] = { ...entry, models };
    } catch (error) {
      const reason = (error as Error).message;
      // A provider that is down is not asked again on every command: the attempt
      // is recorded too, so the next run reads the cache and the dashboard's
      // refresh is what retries.
      cache[name] = { at: new Date(now()).toISOString(), models: cached?.models ?? declared };
      cacheChanged = true;
      if (cached) {
        providers[name] = { ...entry, models: cached.models };
        notes[name] = `${reason}; showing the list from ${cached.at}`;
      } else {
        providers[name] = { ...entry, models: declared };
        notes[name] = declared.length
          ? `${reason}; showing the ids this provider declares in eva.config.ts`
          : `${reason}, and there is no cached list to fall back on`;
      }
    }
  }

  if (cacheChanged) writeModelCache(options.path, cache);
  return { config: { ...config, providers }, notes, asked };
}
