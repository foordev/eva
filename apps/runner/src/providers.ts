/**
 * Providers as data: the catalog, the file the dashboard writes, and the merge.
 *
 * `eva.config.ts` no longer lists providers. At startup the effective provider
 * map is built from three places, in this order:
 *
 *   1. the catalog in `catalog.ts`, which covers the providers eva ships with,
 *   2. `~/.eva/providers.json`, written by the dashboard's form for anything else,
 *   3. `eva.config.ts`, which wins where it still declares something, so an
 *      existing config keeps working and a person can always override the table.
 *
 * Keys are never in any of them. A provider entry holds a reference
 * (`env:NAME`), and the value lives in the OS keyring or the encrypted file.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { EvaConfig, ProviderConfig } from "@eva/config";
import { PROVIDER_CATALOG, keyNameFor, type CatalogPrice } from "./catalog";

export type CustomProvider = {
  baseURL: string;
  kind?: "openai-compatible" | "anthropic" | "openai";
  /** Known ids, used before discovery has answered and if it cannot. */
  models?: string[];
  /** Secret names for this provider's keys, in the order they are tried. */
  keys?: string[];
  prices?: Record<string, CatalogPrice>;
};

export type ProviderFile = { providers: Record<string, CustomProvider> };

export type ProviderRead = { file: ProviderFile; error?: string };

/** A missing file is the normal case. A broken one is reported, not thrown. */
export function readProviderFile(path: string): ProviderRead {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return { file: { providers: {} } };
  }
  try {
    const parsed = JSON.parse(raw) as { providers?: Record<string, CustomProvider> };
    const providers: Record<string, CustomProvider> = {};
    for (const [name, entry] of Object.entries(parsed.providers ?? {})) {
      if (!/^[a-z][a-z0-9-]*$/.test(name)) continue;
      if (typeof entry?.baseURL !== "string" || !/^https?:\/\//.test(entry.baseURL)) continue;
      providers[name] = {
        baseURL: entry.baseURL.replace(/\/$/, ""),
        kind: entry.kind ?? "openai-compatible",
        ...(Array.isArray(entry.models) ? { models: entry.models.filter((id) => typeof id === "string") } : {}),
        ...(Array.isArray(entry.keys)
          ? { keys: entry.keys.filter((name) => typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name)) }
          : {}),
        ...(entry.prices ? { prices: entry.prices } : {}),
      };
    }
    return { file: { providers } };
  } catch {
    return { file: { providers: {} }, error: `${path} is not valid JSON, so only the catalog is in force` };
  }
}

/** Whole-file replace through a rename: a crash cannot leave half a provider. */
export function writeProviderFile(path: string, file: ProviderFile): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  renameSync(temporary, path);
}

export type MergeResult = { config: EvaConfig; error?: string };

/**
 * The config every other part of eva sees: catalog, then the file, then the
 * config file itself. Prices merge the same way, because a ceiling that cannot
 * price a model is not a ceiling.
 */
export function mergeProviders(config: EvaConfig, file: ProviderFile, catalog = PROVIDER_CATALOG): MergeResult {
  const providers: Record<string, ProviderConfig> = {};
  const prices: Record<string, CatalogPrice> = {};

  for (const [name, entry] of Object.entries(catalog)) {
    providers[name] = {
      kind: entry.kind,
      baseURL: entry.baseURL,
      ...(entry.keyName ? { apiKey: `env:${entry.keyName}` } : {}),
      models: [],
      keys: [],
    };
    for (const [model, price] of Object.entries(entry.prices ?? {})) {
      prices[`${name}/${model}`] = price;
    }
  }

  for (const [name, entry] of Object.entries(file.providers)) {
    providers[name] = {
      kind: entry.kind ?? "openai-compatible",
      baseURL: entry.baseURL,
      apiKey: `env:${keyNameFor(name)}`,
      models: entry.models ?? [],
      keys: entry.keys ?? [],
    };
    for (const [model, price] of Object.entries(entry.prices ?? {})) {
      prices[`${name}/${model}`] = price;
    }
  }

  for (const [name, entry] of Object.entries(config.providers)) {
    providers[name] = { ...entry, models: entry.models ?? [] };
  }
  for (const [ref, price] of Object.entries(config.subagents.prices)) {
    prices[ref] = price;
  }

  return {
    config: {
      ...config,
      providers,
      subagents: { ...config.subagents, prices },
    },
  };
}

/** The price of a `provider/model` ref, or undefined when nothing prices it. */
export function priceOf(config: EvaConfig, ref: string): CatalogPrice | undefined {
  return config.subagents.prices[ref];
}
