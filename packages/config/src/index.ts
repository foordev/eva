/**
 * The config layer: one typed object built from eva.config.ts, env vars and
 * defaults. Secrets are referenced as `env:NAME` and resolved only when a
 * provider is built, so a config file can be committed without leaking one.
 */
import { z } from "zod";

/**
 * Providers with a package of their own. Everything else is spoken to in the
 * OpenAI shape, which is one code path for Ollama, LM Studio, vLLM, DeepSeek,
 * Together, OpenRouter, Groq and any gateway.
 */
export const BUILT_IN_PROVIDERS = ["anthropic", "openai", "stub"] as const;
export type BuiltInProvider = (typeof BUILT_IN_PROVIDERS)[number];
export type ProviderKind = BuiltInProvider | "openai-compatible";

/**
 * A key is a reference, never a value. `env:NAME` is the only accepted form, so
 * a key cannot end up in the repo, in a config dump or in a log line.
 */
const SecretRef = z
  .string()
  .regex(
    /^(env|keyring):[A-Za-z_][A-Za-z0-9_]*$/,
    'must be a reference like "env:DEEPSEEK_API_KEY" or "keyring:OPENAI_API_KEY", never the key itself',
  );

/**
 * The little bit of the secret store config needs: reading a value by name. The
 * store itself lives in @eva/secrets, so config stays dependency free.
 */
export type SecretSource = {
  get(name: string): string | undefined;
  has(name: string): boolean;
  /** Which backend answered, so a status line does not claim a keyring that is not there. */
  kind?: string;
};

export const ProviderSchema = z.object({
  /**
   * Omit it for a built-in name. Any other name needs `"openai-compatible"`
   * plus a baseURL, which is what makes the long tail one code path.
   */
  kind: z.enum(["anthropic", "openai", "stub", "openai-compatible"]).optional(),
  apiKey: SecretRef.optional(),
  baseURL: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  /** Default model id, so a role can name the provider alone: `model: "ollama"`. */
  modelId: z.string().min(1).optional(),
  /**
   * Every model this provider may be asked for. The switcher lists exactly these
   * and refuses anything else, so a typo in a model id is a refusal at the
   * dashboard rather than a failed run later.
   */
  models: z.array(z.string().min(1)).default([]),
  /**
   * Secret names for this provider's keys, in the order they are tried. More
   * than one makes a pool: a throttled key cools down and the next one answers.
   * Names only, so a config file can never hold a value.
   */
  keys: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/)).default([]),
});
export type ProviderConfig = z.infer<typeof ProviderSchema>;

function isBuiltIn(name: string): name is BuiltInProvider {
  return (BUILT_IN_PROVIDERS as readonly string[]).includes(name);
}

/** The kind an entry is, once the name and an explicit `kind` are both considered. */
export function providerKind(name: string, entry: ProviderConfig | undefined): ProviderKind {
  if (entry?.kind) return entry.kind;
  return isBuiltIn(name) ? name : "openai-compatible";
}

function checkURL(value: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return "is not a URL";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "must be http or https";
  }
  return null;
}

export const RoleSchema = z.object({
  /** `provider/model-id`, the same string the AI SDK accepts. */
  model: z.string(),
  fallback: z.array(z.string()).default([]),
});
export type RoleConfig = z.infer<typeof RoleSchema>;

export const ConfigSchema = z.object({
  /** Nothing outside this directory is readable or writable by default. */
  workspaceRoot: z.string().default("~/eva-workspace"),
  database: z.string().default("./.eva/eva.db"),
  roles: z.record(z.string(), RoleSchema),
  providers: z.record(z.string(), ProviderSchema).default({}),
  approvals: z
    .object({
      /** The table says medium is auto at the keyboard. This can tighten it. */
      mediumAtKeyboard: z.enum(["auto", "ask"]).default("auto"),
      timeoutMs: z.number().int().positive().default(60_000),
    })
    .prefault({}),
  shell: z
    .object({
      /** Binaries that may run without being treated as an unknown command. */
      allowlist: z
        .array(z.string())
        .default([
          "ls", "cat", "head", "tail", "wc", "grep", "rg", "find", "file",
          "git", "bun", "node", "jq", "date", "whoami", "pwd", "uname", "df", "du",
        ]),
      timeoutMs: z.number().int().positive().default(20_000),
    })
    .prefault({}),
  loop: z
    .object({ maxSteps: z.number().int().positive().default(12) })
    .prefault({}),
  /**
   * Memory. The recent window and the facts cap are what keep a long
   * conversation from growing the prompt: everything older becomes a summary,
   * and facts are retrieved by relevance rather than injected whole.
   */
  memory: z
    .object({
      /** Turns kept verbatim in the prompt. */
      recentMessages: z.number().int().positive().default(12),
      /** Facts retrieved per turn, at most. */
      factsInPrompt: z.number().int().positive().default(8),
      /** A hard ceiling on the assembled prompt, in characters. */
      contextChars: z.number().int().positive().default(8000),
      /** Summarise once this many messages have piled up beyond the summary. */
      summariseAfter: z.number().int().positive().default(40),
      /** Where the readable copy of what eva knows is rendered. */
      knowledgeDir: z.string().default("~/.eva/knowledge"),
    })
    .prefault({}),
  /**
   * Voice. Both directions are local by default and `none` means the page has no
   * microphone control at all: a recogniser that is not configured must not
   * produce a button that looks like it is listening.
   */
  voice: z
    .object({
      stt: z
        .object({
          kind: z.enum(["none", "whisper-server"]).default("none"),
          /** whisper.cpp's own http server, which takes a wav and returns text. */
          url: z.string().default("http://127.0.0.1:8080"),
          language: z.string().default("ar"),
          /** ffmpeg turns the browser's webm/opus clip into the 16 kHz wav it wants. */
          ffmpeg: z.string().default("ffmpeg"),
        })
        .prefault({}),
      tts: z
        .object({
          kind: z.enum(["none", "piper"]).default("none"),
          command: z.string().default("piper"),
          /** Piper's own arguments, e.g. --model ~/.eva/voices/ar_JO-kareem.onnx */
          args: z.array(z.string()).default([]),
        })
        .prefault({}),
    })
    .prefault({}),
  /**
   * Where the runner keeps the choices that change without a restart. The config
   * file is the default and the fallback; this file is read per run.
   */
  overrides: z
    .object({ roles: z.string().default("~/.eva/roles.json") })
    .prefault({}),
  /** The clock: how often the runner checks for due wakes, and how late is late. */
  wakes: z
    .object({
      tickSeconds: z.number().int().min(1).default(15),
      /** Past this, a fired wake says it was late and by how much. */
      lateGraceSeconds: z.number().int().nonnegative().default(60),
      maxPending: z.number().int().positive().default(50),
    })
    .prefault({}),
  /**
   * The sub-agent layer. Caps are refusals, not warnings, and every role a child
   * may run on is named here rather than chosen by a model.
   */
  subagents: z
    .object({
      /** The role a child runs on when the parent names none. */
      workerRole: z.string().default("worker"),
      /** The only other roles a child may be given. Empty means it cannot be promoted. */
      escalatedRoles: z.array(z.string()).default([]),
      /** 1 means eva may spawn children and a child may not spawn at all. */
      maxDepth: z.number().int().min(0).max(4).default(1),
      /** Children running at once, across every conversation. */
      maxConcurrent: z.number().int().positive().default(3),
      /** Children per top-level job. */
      maxPerJob: z.number().int().positive().default(6),
      /** A child's result is capped; anything longer is written to a file. */
      maxResultChars: z.number().int().positive().default(2000),
      jobSpendCeilingUsd: z.number().positive().default(0.5),
      daySpendCeilingUsd: z.number().positive().default(5),
      /** US dollars per million tokens, keyed by provider/model. Config, not code. */
      prices: z
        .record(z.string(), z.object({ in: z.number().nonnegative(), out: z.number().nonnegative() }))
        .default({}),
      /** A child's medium-tier call asks even at the keyboard. */
      childMediumAtKeyboard: z.enum(["auto", "ask"]).default("ask"),
    })
    .prefault({}),
}).superRefine((config, ctx) => {
  for (const [name, entry] of Object.entries(config.providers)) {
    const kind = providerKind(name, entry);
    const at = ["providers", name];
    if (!entry.kind && !isBuiltIn(name)) {
      ctx.addIssue({
        code: "custom",
        path: at,
        message:
          `is not a built-in provider. Add kind: "openai-compatible" and a baseURL, ` +
          `which covers Ollama, LM Studio, vLLM, DeepSeek, Together, OpenRouter and any gateway.`,
      });
      continue;
    }
    if (kind === "openai-compatible" && !entry.baseURL) {
      ctx.addIssue({
        code: "custom",
        path: [...at, "baseURL"],
        message: 'is required for an openai-compatible provider, for example "http://127.0.0.1:11434/v1"',
      });
    }
    if (entry.baseURL) {
      const problem = checkURL(entry.baseURL);
      if (problem) ctx.addIssue({ code: "custom", path: [...at, "baseURL"], message: problem });
    }
  }
});
export type EvaConfig = z.infer<typeof ConfigSchema>;
/** What a config file is allowed to leave out. */
export type EvaConfigInput = z.input<typeof ConfigSchema>;

/** Typed identity function: gives eva.config.ts completion and checking. */
export function defineConfig(config: EvaConfigInput): EvaConfigInput {
  return config;
}

export class ConfigError extends Error {}

/** `~/x` becomes an absolute path. Anything relative stays relative. */
export function expandHome(path: string): string {
  if (path === "~") return process.env.HOME ?? path;
  if (path.startsWith("~/")) return (process.env.HOME ?? "~") + path.slice(1);
  return path;
}

/** Resolve `env:NAME` against the environment. Bun loads `.env` for us. */
export function resolveSecret(ref: string | undefined, label: string): string | undefined {
  if (ref === undefined) return undefined;
  if (!ref.startsWith("env:")) return ref;
  const name = ref.slice(4);
  const value = process.env[name];
  if (!value) {
    throw new ConfigError(
      `${label} needs the environment variable ${name}, and it is not set. ` +
        `Copy .env.example to .env and fill it in, or point the role at the stub provider.`,
    );
  }
  return value;
}

export type ModelRef = { provider: string; modelId: string };

/** `anthropic/claude-x` becomes `{ provider: "anthropic", modelId: "claude-x" }`. */
export function parseModelRef(ref: string): ModelRef {
  const slash = ref.indexOf("/");
  if (slash <= 0 || slash === ref.length - 1) {
    throw new ConfigError(
      `Model "${ref}" is not a provider/model string. Example: openai-compatible/llama3.1 or stub/echo.`,
    );
  }
  return { provider: ref.slice(0, slash), modelId: ref.slice(slash + 1) };
}

/**
 * `anthropic/claude-x`, or just `ollama` when the provider declares a default
 * `modelId`. The short form exists so a local endpoint is one config line rather
 * than a model name repeated in every role.
 */
export function resolveModelRef(config: EvaConfig, ref: string): ModelRef {
  if (!ref.includes("/")) {
    const entry = config.providers[ref];
    if (entry?.modelId) return { provider: ref, modelId: entry.modelId };
    throw new ConfigError(
      `Model "${ref}" names no model id. Write "${ref}/<model-id>", or set providers.${ref}.modelId.`,
    );
  }
  return parseModelRef(ref);
}

/**
 * The hosts the model layer may reach, derived from the roles and nothing else.
 * This is the list the guarded fetch wrapper consumes: a custom provider is
 * allowed because a human wrote it in config, not because a call asked for it,
 * and a provider no role names is not reachable at all.
 */
export function egressHosts(config: EvaConfig): string[] {
  const hosts = new Set<string>();
  for (const role of Object.values(config.roles)) {
    for (const ref of [role.model, ...role.fallback]) {
      const { provider } = resolveModelRef(config, ref);
      const entry = config.providers[provider];
      const kind = providerKind(provider, entry);
      if (kind === "stub") continue;
      if (entry?.baseURL) {
        hosts.add(new URL(entry.baseURL).host);
        continue;
      }
      if (kind === "anthropic") hosts.add("api.anthropic.com");
      else if (kind === "openai") hosts.add("api.openai.com");
    }
  }
  return [...hosts].sort();
}

/**
 * Values that must never reach a log line, an error message or a database row.
 * Collected from the environment through the config's `env:NAME` references, so
 * the config file itself still holds no secret.
 */
export function secretValues(
  config: EvaConfig,
  store?: SecretSource,
): Array<{ name: string; value: string }> {
  const found = new Map<string, string>();
  for (const entry of Object.values(config.providers)) {
    if (entry.apiKey) {
      const name = entry.apiKey.slice(entry.apiKey.indexOf(":") + 1);
      const value = entry.apiKey.startsWith("keyring:")
        ? store?.get(name)
        : (process.env[name] ?? store?.get(name));
      if (value && value.length >= 6) found.set(name, value);
    }
    for (const [header, value] of Object.entries(entry.headers ?? {})) {
      if (/authorization|api[-_]?key|token|secret/i.test(header) && value.length >= 6) {
        found.set(header, value);
      }
    }
  }
  return [...found.entries()].map(([name, value]) => ({ name, value }));
}

/** Scrubs every known secret, plus anything shaped like a bearer token or a key. */
export function createRedactor(config: EvaConfig, store?: SecretSource): (text: string) => string {
  const secrets = secretValues(config, store);
  return (text) => {
    let out = text;
    for (const { name, value } of secrets) out = out.split(value).join(`[redacted:${name}]`);
    out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi, "$1[redacted]");
    out = out.replace(/\b(sk|pk|rk|gsk|xai)-[A-Za-z0-9_-]{8,}/g, "[redacted]");
    return out;
  };
}

/** One safe line per provider for `eva status`. Never includes a key. */
export function describeProviders(config: EvaConfig, store?: SecretSource): string[] {
  return Object.entries(config.providers).map(([name, entry]) => {
    const kind = providerKind(name, entry);
    const where = entry.baseURL ? new URL(entry.baseURL).host : kind;
    let key = "no key";
    if (entry.apiKey) {
      const ref = entry.apiKey;
      const secretName = ref.slice(ref.indexOf(":") + 1);
      const inEnv = ref.startsWith("env:") && Boolean(process.env[secretName]);
      const inStore = store?.has(secretName) ?? false;
      // Say which store actually holds it. Calling an encrypted file a keyring
      // is the kind of small lie that makes someone trust the wrong thing.
      const where = store?.kind === "file" ? "file" : "keyring";
      key = inEnv ? "key set (env)" : inStore ? `key set (${where})` : "key missing";
    }
    // One id is worth naming; a discovered list of thirty is not, so it becomes
    // a count. The dashboard is where the list itself belongs.
    const model = entry.modelId
      ? ` model ${entry.modelId}`
      : entry.models?.length === 1
        ? ` model ${entry.models[0]}`
        : entry.models?.length
          ? ` ${entry.models.length} models`
          : "";
    return `${name.padEnd(12)} ${kind.padEnd(18)} ${where} ${key}${model}`;
  });
}

/** Load eva.config.ts (or a path given on the command line) and validate it. */
export async function loadConfig(path?: string): Promise<EvaConfig> {
  const target = path ?? process.env.EVA_CONFIG ?? `${process.cwd()}/eva.config.ts`;
  let raw: unknown;
  try {
    const mod = (await import(target)) as { default?: unknown };
    raw = mod.default ?? mod;
  } catch (error) {
    throw new ConfigError(`Could not load a config at ${target}: ${(error as Error).message}`);
  }
  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    throw new ConfigError(`The config at ${target} is not valid:\n${issues}`);
  }
  return parsed.data;
}

/** The role's model chain, main first. */
export function roleChain(config: EvaConfig, role: string): string[] {
  const entry = config.roles[role];
  if (!entry) {
    throw new ConfigError(
      `No role "${role}" in the config. Add roles.${role} = { model: "..." }.`,
    );
  }
  return [entry.model, ...entry.fallback];
}

export {
  ROLE_NAMES,
  activeModel,
  checkRoleChoice,
  declaredModels,
  modelProblem,
  providerEntry,
  readRoleOverride,
  roleOverridePath,
  runtimeConfig,
  writeRoleOverride,
  type ChoiceCheck,
  type OverrideRead,
  type RoleName,
  type RoleOverride,
  type RuntimeConfig,
} from "./roles";
