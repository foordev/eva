import type { EvaConfigInput } from "@eva/config";

/**
 * What eva is told, not what it knows.
 *
 * Roles, the workspace, voice and the caps live here. Providers do not: they are
 * a catalog in the runner (`apps/runner/src/catalog.ts`) plus whatever the
 * dashboard adds to `~/.eva/providers.json`, and the models they serve are asked
 * for rather than listed. A provider is usable once its key is in the keyring,
 * with no edit to this file. Prices for models the catalog does not price go in
 * `subagents.prices` below, because a spend ceiling that cannot price a model
 * does not have a ceiling.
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
      // Groq, per million tokens, from console.groq.com/docs/models on
      // 11 December 2026. Every model the groq block offers has a line here: an
      // unpriced model counts as zero, which makes a ceiling naming it useless.
      "groq/openai/gpt-oss-120b": { in: 0.33, out: 0.71 },
      "groq/openai/gpt-oss-20b": { in: 0.17, out: 0.36 },
      "groq/qwen/qwen3.8-27b": { in: 0.8, out: 4 },
      "openai/gpt-6.2-sol": { in: 2, out: 10 },
      "openai/gpt-6.2-astra": { in: 8, out: 40 },
      "openai/gpt-6-luna": { in: 0.05, out: 0.25 },
    },
  },
};

export default config;
