/**
 * The config layer: one typed object built from eva.config.ts, env vars and
 * defaults. Secrets are referenced as `env:NAME` and resolved only when a
 * provider is built, so a config file can be committed without leaking one.
 */
import { z } from "zod";

export const ProviderSchema = z.object({
  /** `env:NAME` or a literal. Literals are allowed but discouraged. */
  apiKey: z.string().optional(),
  baseURL: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
});
export type ProviderConfig = z.infer<typeof ProviderSchema>;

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
