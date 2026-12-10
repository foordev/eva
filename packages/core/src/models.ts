/**
 * Model resolution: one string in config becomes a language model. The provider
 * packages are real dependencies, so a missing one is a type error rather than a
 * surprise at runtime, and a missing key is a sentence a human can act on.
 */
import type { LanguageModel } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { ConfigError, parseModelRef, resolveSecret, type EvaConfig } from "@eva/config";
import { createStubModel, type StubScript } from "./stub-provider";

export type ResolvedModel = { ref: string; model: LanguageModel };

export type ModelOptions = {
  /** Scripted steps for the stub provider, used by the tests and the demo. */
  stubScript?: StubScript[];
};

export function resolveModel(ref: string, config: EvaConfig, options: ModelOptions = {}): ResolvedModel {
  const { provider, modelId } = parseModelRef(ref);
  const providerConfig = config.providers[provider];

  if (provider === "stub") {
    return { ref, model: createStubModel(modelId, options.stubScript ?? []) };
  }

  if (provider === "anthropic") {
    const apiKey = resolveSecret(providerConfig?.apiKey ?? "env:ANTHROPIC_API_KEY", `${ref} apiKey`);
    return {
      ref,
      model: createAnthropic({ apiKey, headers: providerConfig?.headers })(modelId),
    };
  }

  if (provider === "openai") {
    const apiKey = resolveSecret(providerConfig?.apiKey ?? "env:OPENAI_API_KEY", `${ref} apiKey`);
    return { ref, model: createOpenAI({ apiKey, headers: providerConfig?.headers })(modelId) };
  }

  // Everything else is spoken to in the OpenAI shape: Groq, DeepSeek, xAI,
  // OpenRouter, Ollama, vLLM, and anything else with a compatible endpoint.
  if (!providerConfig?.baseURL) {
    throw new ConfigError(
      `Provider "${provider}" needs a baseURL in config.providers.${provider}, ` +
        `unless it is one of the built-in names (anthropic, openai, stub).`,
    );
  }
  const apiKey = resolveSecret(providerConfig.apiKey, `${ref} apiKey`);
  const compatible = createOpenAICompatible({
    name: provider,
    baseURL: providerConfig.baseURL,
    ...(apiKey ? { apiKey } : {}),
    ...(providerConfig.headers ? { headers: providerConfig.headers } : {}),
  });
  return { ref, model: compatible(modelId) };
}
