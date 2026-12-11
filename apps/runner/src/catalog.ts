/**
 * The providers eva knows how to talk to, as data.
 *
 * A provider used to exist only if someone wrote it into `eva.config.ts`, which
 * is how three bugs in one day happened: a provider with no models to offer, a
 * built-in that the config did not declare, and a block that had to be edited by
 * hand before a key could be used. None of that is configuration. It is a table
 * of endpoints and key names, and it lives here.
 *
 * Everything in this table is reachable with nothing but a key: paste one in the
 * dashboard and the provider is usable. Anything not in the table is added
 * through the dashboard's form and stored in `~/.eva/providers.json`.
 *
 * Prices are per million tokens, and they are here rather than in the config for
 * the same reason: a spend ceiling that cannot price a model does not have a
 * ceiling. A model discovered from a provider and not priced here is refused by
 * the switcher until a price is added, instead of being counted as free.
 */
export type CatalogPrice = { in: number; out: number };

export type CatalogEntry = {
  kind: "anthropic" | "openai" | "openai-compatible";
  baseURL: string;
  /** The environment-style name the key is stored under. Empty means no key. */
  keyName: string;
  prices?: Record<string, CatalogPrice>;
  note?: string;
};

const perMillion = (input: number, output: number): CatalogPrice => ({ in: input, out: output });

export const PROVIDER_CATALOG: Record<string, CatalogEntry> = {
  anthropic: {
    kind: "anthropic",
    baseURL: "https://api.anthropic.com",
    keyName: "ANTHROPIC_API_KEY",
    prices: {
      "claude-sonnet-5-5": perMillion(2, 10),
      "claude-opus-5-5": perMillion(4, 20),
      "claude-haiku-5-5": perMillion(0.5, 2.5),
    },
  },
  openai: {
    kind: "openai",
    baseURL: "https://api.openai.com/v1",
    keyName: "OPENAI_API_KEY",
    prices: {
      "gpt-6.2-sol": perMillion(2, 10),
      "gpt-6.2-astra": perMillion(8, 40),
      "gpt-6-luna": perMillion(0.05, 0.25),
    },
  },
  // Groq's prices and ids are the ones its models page listed on 11 December
  // 2026. Llama 3.3 70B Versatile, qwen3-32b and kimi-k2-instruct are shut down
  // there, so they are not listed and discovery will not offer them.
  groq: {
    kind: "openai-compatible",
    baseURL: "https://api.groq.com/openai/v1",
    keyName: "GROQ_API_KEY",
    prices: {
      "openai/gpt-oss-120b": perMillion(0.33, 0.71),
      "openai/gpt-oss-20b": perMillion(0.17, 0.36),
      "qwen/qwen3.8-27b": perMillion(0.8, 4),
    },
  },
  deepseek: {
    kind: "openai-compatible",
    baseURL: "https://api.deepseek.com",
    keyName: "DEEPSEEK_API_KEY",
    prices: {
      "deepseek-flash": perMillion(0.3, 1.2),
      "deepseek-v4-pro": perMillion(1.32, 3.96),
    },
  },
  openrouter: {
    kind: "openai-compatible",
    baseURL: "https://openrouter.ai/api/v1",
    keyName: "OPENROUTER_API_KEY",
    note: "Model ids contain a slash, and OpenRouter prices them itself; add a line to subagents.prices before choosing one.",
  },
  together: {
    kind: "openai-compatible",
    baseURL: "https://api.together.xyz/v1",
    keyName: "TOGETHER_API_KEY",
  },
  ollama: {
    kind: "openai-compatible",
    baseURL: "http://127.0.0.1:11434/v1",
    keyName: "",
    note: "Local, no key. Nothing leaves the machine.",
  },
};

export const catalogNames = (): string[] => Object.keys(PROVIDER_CATALOG).sort();

export function catalogEntry(name: string): CatalogEntry | undefined {
  return PROVIDER_CATALOG[name];
}

/** The name a custom provider's key is stored under: `my-host` → `MY_HOST_API_KEY`. */
export function keyNameFor(provider: string): string {
  return `${provider.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "")}_API_KEY`;
}
