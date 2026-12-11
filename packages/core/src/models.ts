/**
 * Model resolution: one string in config becomes a language model, whether the
 * provider has a package of its own or is any OpenAI-compatible endpoint. The
 * registry lives in @eva/config, so a custom provider is a config entry rather
 * than a code change, and it lands on the same LanguageModel interface as the
 * built-ins: fallback, token accounting and the audit row cannot tell them
 * apart.
 */
import type { LanguageModel } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  ConfigError,
  providerKind,
  resolveModelRef,
  type EvaConfig,
  type ProviderConfig,
} from "@eva/config";
import { resolveKeyRef, type SecretStore } from "@eva/secrets";
import { createStubModel, type StubScript } from "./stub-provider";
import { withProviderSafeToolNames } from "./tool-names";

export type ResolvedModel = { ref: string; model: LanguageModel };

export type ModelOptions = {
  /** Scripted steps for the stub provider, used by the tests and the demo. */
  stubScript?: StubScript[];
  /** Where `keyring:NAME` and unset `env:NAME` references are looked up. */
  secrets?: SecretStore;
};

export function resolveModel(ref: string, config: EvaConfig, options: ModelOptions = {}): ResolvedModel {
  const { provider, modelId } = resolveModelRef(config, ref);
  const entry: ProviderConfig | undefined = config.providers[provider];
  const kind = providerKind(provider, entry);
  const label = `${ref} apiKey`;

  if (kind === "stub") {
    return { ref, model: createStubModel(modelId, options.stubScript ?? []) };
  }

  if (kind === "anthropic") {
    const apiKey = resolveKeyRef(entry?.apiKey ?? "env:ANTHROPIC_API_KEY", label, options.secrets);
    return {
      ref,
      model: withProviderSafeToolNames(
        createAnthropic({
          apiKey,
          headers: entry?.headers,
          ...(entry?.baseURL ? { baseURL: entry.baseURL } : {}),
        })(modelId),
      ),
    };
  }

  if (kind === "openai") {
    const apiKey = resolveKeyRef(entry?.apiKey ?? "env:OPENAI_API_KEY", label, options.secrets);
    return {
      ref,
      model: withProviderSafeToolNames(
        createOpenAI({
          apiKey,
          headers: entry?.headers,
          ...(entry?.baseURL ? { baseURL: entry.baseURL } : {}),
        })(modelId),
      ),
    };
  }

  // One code path for the long tail: Ollama, LM Studio, vLLM, DeepSeek,
  // Together, OpenRouter, Groq, or a gateway in front of any of them.
  if (!entry?.baseURL) {
    throw new ConfigError(
      `Provider "${provider}" needs a baseURL in config.providers.${provider}. ` +
        `Built-in providers are: anthropic, openai, stub.`,
    );
  }
  const apiKey = resolveKeyRef(entry.apiKey, label, options.secrets);
  const compatible = createOpenAICompatible({
    name: provider,
    baseURL: entry.baseURL,
    ...(apiKey ? { apiKey } : {}),
    ...(entry.headers ? { headers: entry.headers } : {}),
  });
  // The boundary: tool names leave as `fs_read` and come back as `fs.read`,
  // so the tier table, the audit rows and the docs keep the names they have.
  return { ref, model: withProviderSafeToolNames(compatible(modelId)) };
}
