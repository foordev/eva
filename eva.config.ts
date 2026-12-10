import type { EvaConfigInput } from "@eva/config";

/**
 * Default config. The chat role points at the stub provider so `bun run chat`
 * works with no key and no network; swap it for a real provider when a key is in
 * .env. Nothing secret belongs here: keys are `env:NAME` references.
 *
 * The type import is deliberate and erased at runtime, so a compiled binary can
 * still load this file from disk with nothing else installed.
 */
const config: EvaConfigInput = {
  workspaceRoot: "~/eva-workspace",
  database: "./.eva/eva.db",
  roles: {
    chat: { model: "stub/echo", fallback: [] },
    // chat: { model: "anthropic/claude-sonnet-4-5", fallback: ["openai/gpt-5"] },
    // summary: { model: "openai/gpt-5-mini" },
  },
  providers: {
    anthropic: { apiKey: "env:ANTHROPIC_API_KEY" },
    openai: { apiKey: "env:OPENAI_API_KEY" },
    // Anything without a package of its own is one openai-compatible block:
    // baseURL, an optional key reference, optional headers, optional default model.
    groq: {
      kind: "openai-compatible",
      apiKey: "env:GROQ_API_KEY",
      baseURL: "https://api.groq.com/openai/v1",
    },
    ollama: { kind: "openai-compatible", baseURL: "http://127.0.0.1:11434/v1", modelId: "llama3.1" },
    // lmstudio: { kind: "openai-compatible", baseURL: "http://127.0.0.1:1234/v1" },
    // deepseek: { kind: "openai-compatible", apiKey: "env:DEEPSEEK_API_KEY", baseURL: "https://api.deepseek.com/v1" },
    // openrouter: { kind: "openai-compatible", apiKey: "env:OPENROUTER_API_KEY", baseURL: "https://openrouter.ai/api/v1", headers: { "HTTP-Referer": "https://github.com/foordev/eva" } },
  },
};

export default config;
