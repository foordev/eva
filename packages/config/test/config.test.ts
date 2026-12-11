import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConfigError,
  ConfigSchema,
  createRedactor,
  describeProviders,
  declaredModels,
  egressHosts,
  expandHome,
  loadConfig,
  parseModelRef,
  providerKind,
  resolveModelRef,
  resolveSecret,
  roleChain,
} from "../src/index";

const minimal = { roles: { chat: { model: "stub/echo" } } };

describe("config", () => {
  test("defaults fill in without a config file saying so", () => {
    const parsed = ConfigSchema.parse(minimal);
    expect(parsed.workspaceRoot).toBe("~/eva-workspace");
    expect(parsed.database).toBe("./.eva/eva.db");
    expect(parsed.approvals.mediumAtKeyboard).toBe("auto");
    expect(parsed.loop.maxSteps).toBe(12);
    expect(parsed.shell.allowlist).toContain("git");
    expect(parsed.roles.chat?.fallback).toEqual([]);
  });

  test("a role without a model is a validation error", () => {
    expect(ConfigSchema.safeParse({ roles: { chat: { fallback: [] } } }).success).toBe(false);
  });

  test("provider/model strings are split, not guessed", () => {
    expect(parseModelRef("anthropic/claude-sonnet-5-5")).toEqual({
      provider: "anthropic",
      modelId: "claude-sonnet-5-5",
    });
    expect(parseModelRef("openrouter/meta/llama-3")).toEqual({
      provider: "openrouter",
      modelId: "meta/llama-3",
    });
    expect(() => parseModelRef("justamodel")).toThrow(ConfigError);
    expect(() => parseModelRef("/leading")).toThrow(ConfigError);
  });

  test("env: references resolve, and a missing one names the variable", () => {
    process.env.EVA_TEST_KEY = "sk-test-123";
    expect(resolveSecret("env:EVA_TEST_KEY", "test")).toBe("sk-test-123");
    expect(() => resolveSecret("env:EVA_TEST_MISSING", "chat role")).toThrow(/EVA_TEST_MISSING/);
    expect(resolveSecret(undefined, "test")).toBeUndefined();
  });

  test("~/ expands against HOME", () => {
    process.env.HOME = "/home/tester";
    expect(expandHome("~/eva-workspace")).toBe("/home/tester/eva-workspace");
    expect(expandHome("/abs/path")).toBe("/abs/path");
  });

  test("loadConfig reads a real file and validates it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "eva-config-"));
    const path = join(dir, "eva.config.ts");
    writeFileSync(
      path,
      `export default { workspaceRoot: "${dir}/ws", roles: { chat: { model: "stub/echo", fallback: ["stub/boom"] } } };\n`,
    );
    const config = await loadConfig(path);
    expect(config.workspaceRoot).toBe(`${dir}/ws`);
    expect(roleChain(config, "chat")).toEqual(["stub/echo", "stub/boom"]);
    expect(() => roleChain(config, "summary")).toThrow(/No role "summary"/);
  });
});

describe("the provider registry", () => {
  const withProviders = (providers: unknown, model = "stub/echo") =>
    ConfigSchema.safeParse({ roles: { chat: { model } }, providers });

  test("a built-in name needs no kind, and its kind is its name", () => {
    const parsed = ConfigSchema.parse({
      roles: { chat: { model: "openai/gpt-6.2-sol" } },
      providers: { openai: { apiKey: "env:OPENAI_API_KEY" } },
    });
    expect(providerKind("openai", parsed.providers.openai)).toBe("openai");
    expect(providerKind("stub", undefined)).toBe("stub");
  });

  test("an unlisted provider must say it is openai-compatible and give a baseURL", () => {
    const missingKind = withProviders({ lmstudio: { baseURL: "http://127.0.0.1:1234/v1" } });
    expect(missingKind.success).toBe(false);
    const message = missingKind.success ? "" : missingKind.error.issues[0]?.message ?? "";
    expect(message).toContain("openai-compatible");

    const missingBase = withProviders({ lmstudio: { kind: "openai-compatible" } });
    expect(missingBase.success).toBe(false);

    const good = withProviders({
      lmstudio: { kind: "openai-compatible", baseURL: "http://127.0.0.1:1234/v1" },
    });
    expect(good.success).toBe(true);
  });

  test("a baseURL that is not an http(s) URL is refused", () => {
    expect(
      withProviders({ local: { kind: "openai-compatible", baseURL: "file:///etc/passwd" } }).success,
    ).toBe(false);
    expect(withProviders({ local: { kind: "openai-compatible", baseURL: "not a url" } }).success).toBe(
      false,
    );
  });

  test("a key is a reference, never a value", () => {
    expect(withProviders({ openai: { apiKey: "sk-live-abc123" } }).success).toBe(false);
    expect(withProviders({ openai: { apiKey: "env:OPENAI_API_KEY" } }).success).toBe(true);
  });

  test("a provider can carry a default model id, so a role names it alone", () => {
    const config = ConfigSchema.parse({
      roles: { chat: { model: "ollama", fallback: ["ollama/other"] } },
      providers: {
        ollama: { kind: "openai-compatible", baseURL: "http://127.0.0.1:11434/v1", modelId: "llama3.1" },
      },
    });
    expect(resolveModelRef(config, "ollama")).toEqual({ provider: "ollama", modelId: "llama3.1" });
    // A model id nobody has to keep current: this test is about the shape of
    // `provider/model`, not about which models exist today.
    expect(resolveModelRef(config, "ollama/some-local-model")).toEqual({
      provider: "ollama",
      modelId: "some-local-model",
    });
    expect(() => resolveModelRef(config, "openai")).toThrow(/modelId/);
  });

  test("a model id that itself contains a slash resolves, because only the first slash separates", () => {
    // A provider whose model ids are namespaced, like "empero/otter-alpha". The
    // provider is the part before the FIRST slash; everything after it is the
    // model id, slashes included.
    expect(parseModelRef("empero/empero/otter-alpha")).toEqual({
      provider: "empero",
      modelId: "empero/otter-alpha",
    });

    // The same thing written the short way, with the model id in the provider
    // block, so the role does not repeat the provider name.
    const config = ConfigSchema.parse({
      roles: { chat: { model: "empero", fallback: [] } },
      providers: {
        empero: {
          kind: "openai-compatible",
          apiKey: "env:EMPERO_API_KEY",
          baseURL: "https://api.empero.org/v1",
          modelId: "empero/otter-alpha",
        },
      },
    });
    expect(resolveModelRef(config, "empero")).toEqual({ provider: "empero", modelId: "empero/otter-alpha" });
    expect(egressHosts(config)).toEqual(["api.empero.org"]);
  });

  test("the egress allowlist is the model chain's hosts, and nothing else", () => {
    const config = ConfigSchema.parse({
      roles: { chat: { model: "local", fallback: ["anthropic/claude-sonnet-5-5"] } },
      providers: {
        local: { kind: "openai-compatible", baseURL: "http://127.0.0.1:11434/v1", modelId: "llama3.1" },
        unused: { kind: "openai-compatible", baseURL: "https://api.example.com/v1" },
      },
    });
    expect(egressHosts(config)).toEqual(["127.0.0.1:11434", "api.anthropic.com"]);
  });

  test("the redactor scrubs resolved keys, bearer tokens and key-shaped strings", () => {
    process.env.EVA_TEST_REDACT_KEY = "super-secret-value-1234";
    const config = ConfigSchema.parse({
      roles: { chat: { model: "local" } },
      providers: {
        local: {
          kind: "openai-compatible",
          baseURL: "http://127.0.0.1:11434/v1",
          apiKey: "env:EVA_TEST_REDACT_KEY",
        },
      },
    });
    const redact = createRedactor(config);
    expect(redact("Incorrect key super-secret-value-1234 provided")).toBe(
      "Incorrect key [redacted:EVA_TEST_REDACT_KEY] provided",
    );
    expect(redact("Authorization: Bearer abcdef1234567890")).toBe("Authorization: Bearer [redacted]");
    expect(redact("token sk-abcdefghijklmnop")).toBe("token [redacted]");
  });

  test("describeProviders says whether a key is set, never what it is", () => {
    process.env.EVA_TEST_DESCRIBE_KEY = "another-secret-value-9876";
    const config = ConfigSchema.parse({
      roles: { chat: { model: "local" } },
      providers: {
        local: {
          kind: "openai-compatible",
          baseURL: "http://127.0.0.1:11434/v1",
          apiKey: "env:EVA_TEST_DESCRIBE_KEY",
          modelId: "llama3.1",
        },
        openai: { apiKey: "env:EVA_TEST_MISSING_KEY" },
      },
    });
    const lines = describeProviders(config);
    expect(lines.join("\n")).not.toContain("another-secret-value-9876");
    expect(lines[0]).toContain("key set");
    expect(lines[1]).toContain("key missing");
  });
});

describe("the config that ships", () => {
  test("empero is declared, so it appears in the dashboard's models without an edit", async () => {
    const shipped = await loadConfig(`${import.meta.dir}/../../../eva.config.ts`);
    expect(declaredModels(shipped, "empero")).toEqual(["empero/otter-alpha"]);
    const entry = shipped.providers.empero;
    expect(entry?.kind).toBe("openai-compatible");
    expect(entry?.apiKey).toBe("env:EMPERO_API_KEY");
    expect(entry?.baseURL).toBe("https://api.empero.org/v1");
    // The roles are untouched: the shipped default is still the stub, and the
    // model is picked from the dashboard rather than baked into the file.
    expect(shipped.roles.chat?.model).toBe("stub/echo");
  });
});
