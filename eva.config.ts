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
    // chat: { model: "anthropic/claude-sonnet-5-5", fallback: ["openai/gpt-6.2-sol"] },
    // worker: { model: "deepseek/deepseek-flash" },
    // summary: { model: "anthropic/claude-haiku-5-5" },
  },
  providers: {
    // `models` is what the dashboard offers for that provider. The switcher
    // refuses anything not listed here, so this is the list, not a suggestion.
    anthropic: {
      apiKey: "env:ANTHROPIC_API_KEY",
      modelId: "claude-sonnet-5-5",
      models: ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"],
    },
    openai: {
      apiKey: "env:OPENAI_API_KEY",
      modelId: "gpt-6.2-sol",
      models: ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6-luna"],
    },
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
    // are deepseek-flash and deepseek-v4-pro; the old chat and reasoner names
    // are not model names any more.
    deepseek: {
      kind: "openai-compatible",
      apiKey: "env:DEEPSEEK_API_KEY",
      baseURL: "https://api.deepseek.com",
      modelId: "deepseek-flash",
      models: ["deepseek-flash", "deepseek-v4-pro"],
    },
    // openrouter: { kind: "openai-compatible", apiKey: "env:OPENROUTER_API_KEY", baseURL: "https://openrouter.ai/api/v1", headers: { "HTTP-Referer": "https://github.com/foordev/eva" } },
    // A provider whose model ids contain a slash: put the id here and the role
    // names the provider alone. `model: "empero"` then means `empero/otter-alpha`.
    // Writing it out, `empero/empero/otter-alpha`, also resolves: only the first
    // slash separates the provider from the model.
    empero: {
      kind: "openai-compatible",
      apiKey: "env:EMPERO_API_KEY",
      baseURL: "https://api.empero.org/v1",
      modelId: "empero/otter-alpha",
      models: ["empero/otter-alpha"],
    },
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
      // Anthropic and OpenAI list these per million tokens today. Chat and its
      // fallback cost the same, so a fallback is not a surprise on the bill.
      "anthropic/claude-sonnet-5-5": { in: 2, out: 10 },
      "anthropic/claude-opus-5-5": { in: 4, out: 20 },
      "anthropic/claude-haiku-5-5": { in: 0.5, out: 2.5 },
      "openai/gpt-6.2-sol": { in: 2, out: 10 },
      "openai/gpt-6.2-astra": { in: 8, out: 40 },
      "openai/gpt-6-luna": { in: 0.05, out: 0.25 },
    },
  },
};

export default config;
