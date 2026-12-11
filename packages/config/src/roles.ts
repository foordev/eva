/**
 * Roles that can change without a restart.
 *
 * `eva.config.ts` is read once, at startup, and stays the default: it says which
 * model each role uses and what the fallback chain is. A person switching models
 * from the dashboard should not have to restart anything, so the choice goes in a
 * small file next to the database, and every run reads it. Config wins nothing
 * here: the file is an override on top of it, and deleting the file puts the
 * config back in charge.
 *
 * Nothing in this file trusts its own input. A provider that is not configured, a
 * provider with no key, a model the provider does not declare, and an empty
 * choice are each refused with the reason, because the alternative is falling
 * back to something the person did not choose, which is the failure that reads as
 * "nothing works" an hour later.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { EvaConfig, SecretSource } from "./index";

export const ROLE_NAMES = ["chat", "worker", "summary"] as const;
export type RoleName = (typeof ROLE_NAMES)[number];

export type RoleOverride = Partial<Record<RoleName, string>> & {
  updatedAt?: string;
  by?: string;
};

const expand = (path: string): string =>
  path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;

/** Where the override lives. Config owns the path so a test can point it anywhere. */
export function roleOverridePath(config: EvaConfig): string {
  return expand(config.overrides.roles);
}

export type OverrideRead = { override: RoleOverride; error?: string };

/** A missing file is the normal case. A broken one is reported, not thrown. */
export function readRoleOverride(path: string): OverrideRead {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return { override: {} };
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const override: RoleOverride = {};
    for (const role of ROLE_NAMES) {
      const value = parsed[role];
      if (typeof value === "string" && value.trim()) override[role] = value.trim();
    }
    if (typeof parsed.updatedAt === "string") override.updatedAt = parsed.updatedAt;
    if (typeof parsed.by === "string") override.by = parsed.by;
    return { override };
  } catch {
    return { override: {}, error: `${path} is not valid JSON, so the config default is in force` };
  }
}

/**
 * Whole-file replace through a rename, so a crash cannot leave half a choice.
 *
 * A value that is not a `provider/model` string is refused before it is written,
 * because the file is read by every run: a bad write here is not one bad run, it
 * is every run until someone notices. The read path still defends itself (see
 * `runtimeConfig`), so a file edited by hand cannot break a run either.
 */
export function writeRoleOverride(path: string, override: RoleOverride): void {
  for (const role of ROLE_NAMES) {
    const value = override[role];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.trim() === "") {
      throw new Error(`refusing to write an empty ${role} role; delete the key instead`);
    }
    const slash = value.indexOf("/");
    if (slash < 1 || slash === value.length - 1) {
      throw new Error(`refusing to write "${value}" for ${role}: it is not provider/model`);
    }
  }
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(override, null, 2)}\n`, "utf8");
  renameSync(temporary, path);
}

/**
 * The built-in providers that need no config entry. `stub` is the one that
 * matters: it is a real model with a fixed script, and it is what every role
 * starts on, so a config that names `stub/echo` and declares no `stub` provider
 * is correct, not broken. Reading it as missing is how the dashboard ended up
 * warning about a healthy default.
 */
const BUILT_IN_DEFAULTS: Record<string, { modelId?: string; models: string[] }> = {
  stub: { modelId: "echo", models: ["echo"] },
};

/** A provider's entry, including the built-in defaults the config omits. */
export function providerEntry(
  config: EvaConfig,
  provider: string,
): EvaConfig["providers"][string] | undefined {
  const entry = config.providers[provider];
  if (entry) return entry;
  const builtIn = BUILT_IN_DEFAULTS[provider];
  return builtIn
    ? {
        kind: provider === "stub" ? "stub" : "openai-compatible",
        models: builtIn.models,
        keys: [],
        ...(builtIn.modelId ? { modelId: builtIn.modelId } : {}),
      }
    : undefined;
}

/** Every model id a provider declares, its default first. */
export function declaredModels(config: EvaConfig, provider: string): string[] {
  const entry = providerEntry(config, provider);
  if (!entry) return [];
  const all = [...(entry.modelId ? [entry.modelId] : []), ...entry.models];
  return [...new Set(all)];
}

export type ChoiceCheck = { ok: true; ref: string } | { ok: false; reason: string };

/**
 * Whether `provider/model` may be chosen for a role. `model` may be empty when
 * the provider declares exactly one, which is how the short form works.
 */
export function checkRoleChoice(
  config: EvaConfig,
  choice: { provider?: string; model?: string },
  store?: SecretSource,
): ChoiceCheck {
  const provider = (choice.provider ?? "").trim();
  if (!provider) return { ok: false, reason: "no provider was chosen" };
  const entry = providerEntry(config, provider);
  if (!entry) {
    return { ok: false, reason: `there is no provider named "${provider}" in this config` };
  }
  const models = declaredModels(config, provider);
  if (models.length === 0) {
    return {
      ok: false,
      reason: `provider "${provider}" declares no models, so there is nothing to choose; add modelId or models to it in eva.config.ts`,
    };
  }
  // Naming the provider alone means its declared default, or its only model.
  const declaredDefault = entry.modelId ?? (models.length === 1 ? models[0]! : "");
  const model = (choice.model ?? "").trim();
  const ref = model || declaredDefault;
  if (!ref) {
    return { ok: false, reason: `provider "${provider}" declares ${models.length} models; say which one` };
  }
  if (!models.includes(ref)) {
    return {
      ok: false,
      reason: `provider "${provider}" does not declare "${ref}". It declares: ${models.join(", ")}`,
    };
  }
  // A key is what makes the choice usable. Stub is the one provider that needs none.
  const kind = entry.kind ?? provider;
  if (kind !== "stub" && entry.apiKey) {
    const name = entry.apiKey.slice(entry.apiKey.indexOf(":") + 1);
    const inEnv = entry.apiKey.startsWith("env:") && Boolean(process.env[name]);
    const inStore = store?.has(name) ?? false;
    if (!inEnv && !inStore) {
      return { ok: false, reason: `provider "${provider}" has no key set for ${name}` };
    }
  }
  return { ok: true, ref: `${provider}/${ref}` };
}

export type RuntimeConfig = {
  config: EvaConfig;
  override: RoleOverride;
  /** Set when the override file exists but could not be used. */
  error?: string;
};

/**
 * The config a run should use: the file, with any valid override applied on top.
 * An override that no longer validates (the provider was removed from config, the
 * key was deleted) is ignored with the reason kept, rather than breaking every run.
 */
export function runtimeConfig(config: EvaConfig, store?: SecretSource): RuntimeConfig {
  const { override, error } = readRoleOverride(roleOverridePath(config));
  const roles = { ...config.roles };
  const problems: string[] = [];
  for (const role of ROLE_NAMES) {
    const chosen = override[role];
    if (!chosen) continue;
    const slash = chosen.indexOf("/");
    const provider = slash === -1 ? chosen : chosen.slice(0, slash);
    const model = slash === -1 ? "" : chosen.slice(slash + 1);
    const check = checkRoleChoice(config, { provider, model }, store);
    if (check.ok) {
      roles[role] = { model: check.ref, fallback: config.roles[role]?.fallback ?? [] };
    } else {
      problems.push(`${role}: ${check.reason}`);
      delete override[role];
    }
  }
  const effective: EvaConfig = { ...config, roles };
  return {
    config: effective,
    override,
    ...(error ? { error } : {}),
    ...(problems.length > 0 ? { error: problems.join("; ") } : {}),
  };
}

/**
 * Why a role cannot answer, in one sentence, or null when it can.
 *
 * `activeModel` says what the role is set to. This says what is wrong with it:
 * nothing set, a provider the config does not declare, or a provider with no key.
 * The page shows this next to "no model", because a state that names no cause is
 * a state that sends someone to the wrong file.
 */
export function modelProblem(config: EvaConfig, role: RoleName, store?: SecretSource): string | null {
  const effective = runtimeConfig(config, store).config;
  const ref = effective.roles[role]?.model?.trim() ?? "";
  if (!ref) {
    return `no model is set for the ${role} role: eva.config.ts has none for it and no override is in force`;
  }
  const slash = ref.indexOf("/");
  const provider = slash === -1 ? ref : ref.slice(0, slash);
  const model = slash === -1 ? "" : ref.slice(slash + 1);
  const check = checkRoleChoice(config, { provider, model }, store);
  if (!check.ok) return `the ${role} role is set to ${ref}, but ${check.reason}`;
  return null;
}

/** The model a role is actually on, for status and for the page's telemetry. */
export function activeModel(config: EvaConfig, role: RoleName, store?: SecretSource): string {
  return runtimeConfig(config, store).config.roles[role]?.model ?? "no model";
}
