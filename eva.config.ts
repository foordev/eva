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
    // eva's own reasoning. This is the orchestrator role: the strong model.
    chat: { model: "stub/echo", fallback: [] },
    // What a sub-agent runs on: cheap on purpose, and never chosen by a model.
    worker: { model: "stub/echo", fallback: [] },
    // chat: { model: "anthropic/claude-sonnet-4-5", fallback: ["openai/gpt-5"] },
    // worker: { model: "deepseek/deepseek-flash" },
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
    // DeepSeek: the documented base URL is the bare host, and the model names
    // are deepseek-flash and deepseek-v4-pro. deepseek-chat is not one of them.
    deepseek: {
      kind: "openai-compatible",
      apiKey: "env:DEEPSEEK_API_KEY",
      baseURL: "https://api.deepseek.com",
      modelId: "deepseek-flash",
    },
    // openrouter: { kind: "openai-compatible", apiKey: "env:OPENROUTER_API_KEY", baseURL: "https://openrouter.ai/api/v1", headers: { "HTTP-Referer": "https://github.com/foordev/eva" } },
  },

  // Voice. Both directions are local, and `none` means the page has no
  // microphone control at all rather than a button that does nothing.
  // whisper.cpp's server takes a wav and answers with text; ffmpeg turns the
  // browser's clip into one. Piper reads the answer on stdin and writes a wav.
  voice: {
    stt: { kind: "none" }, // { kind: "whisper-server", url: "http://127.0.0.1:8080", language: "ar" }
    tts: { kind: "none" }, // { kind: "piper", args: ["--model", "~/.eva/voices/ar_JO-kareem-medium.onnx"] }
  },

  // The sub-agent layer. Caps refuse rather than warn, and a child can only run
  // on a role named here, so a cheap worker cannot promote itself.
  subagents: {
    workerRole: "worker",
    maxDepth: 1,
    maxConcurrent: 3,
    maxPerJob: 6,
    jobSpendCeilingUsd: 0.5,
    daySpendCeilingUsd: 5,
    prices: {
      // Peak prices, per million tokens, so a budget ceiling errs high.
      "deepseek/deepseek-flash": { in: 0.3, out: 1.2 },
      "deepseek/deepseek-v4-pro": { in: 1.32, out: 3.96 },
      "anthropic/claude-sonnet-4-5": { in: 3, out: 15 },
      "openai/gpt-5": { in: 1.25, out: 10 },
    },
  },
};

export default config;
