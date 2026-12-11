import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConfigSchema,
  activeModel,
  checkRoleChoice,
  declaredModels,
  modelProblem,
  providerEntry,
  readRoleOverride,
  runtimeConfig,
  writeRoleOverride,
  type EvaConfig,
} from "../src/index";

const rolesFile = () => join(mkdtempSync(join(tmpdir(), "eva-roles-")), "roles.json");

function config(overrides: Record<string, unknown> = {}): EvaConfig {
  return ConfigSchema.parse({
    roles: { chat: { model: "stub/echo" }, worker: { model: "stub/echo" } },
    overrides: { roles: rolesFile() },
    ...overrides,
  });
}

const withProviders = () =>
  config({
    providers: {
      empero: {
        kind: "openai-compatible",
        apiKey: "env:EMPERO_API_KEY",
        baseURL: "https://api.empero.org/v1",
        modelId: "empero/otter-alpha",
        models: ["empero/otter-alpha", "empero/otter-beta"],
      },
      nokey: { kind: "openai-compatible", baseURL: "https://example.test/v1", models: ["x"] },
      bare: { kind: "openai-compatible", baseURL: "https://example.test/v1" },
    },
  });

const store = (names: string[]) => ({ get: () => undefined, has: (name: string) => names.includes(name) });

describe("choosing a model for a role", () => {
  test("a declared model on a provider with a key is accepted", () => {
    const check = checkRoleChoice(withProviders(), { provider: "empero", model: "empero/otter-beta" }, store(["EMPERO_API_KEY"]));
    expect(check).toEqual({ ok: true, ref: "empero/empero/otter-beta" });
  });

  test("the provider's default model can be chosen by naming the provider alone", () => {
    const check = checkRoleChoice(withProviders(), { provider: "empero" }, store(["EMPERO_API_KEY"]));
    expect(check.ok).toBe(true);
    expect(check.ok && check.ref).toBe("empero/empero/otter-alpha");
  });

  test("an unknown provider is refused, not ignored", () => {
    const check = checkRoleChoice(withProviders(), { provider: "ghost", model: "x" }, store([]));
    expect(check.ok).toBe(false);
    expect(!check.ok && check.reason).toContain('no provider named "ghost"');
  });

  test("a model the provider does not declare is refused, and the list is given", () => {
    const check = checkRoleChoice(withProviders(), { provider: "empero", model: "gpt-9" }, store(["EMPERO_API_KEY"]));
    expect(check.ok).toBe(false);
    expect(!check.ok && check.reason).toContain("does not declare \"gpt-9\"");
    expect(!check.ok && check.reason).toContain("empero/otter-alpha");
  });

  test("a provider with no declared models is refused", () => {
    const check = checkRoleChoice(withProviders(), { provider: "bare" }, store([]));
    expect(check.ok).toBe(false);
    expect(!check.ok && check.reason).toContain("declares no models");
  });

  test("a provider that declares a key reference with no key behind it is refused", () => {
    // `nokey` above declares no key at all, which is how a local endpoint works,
    // so it is allowed. This is the case that matters: a reference that resolves
    // to nothing, where a run would fail with a 401 instead of saying why.
    const check = checkRoleChoice(withProviders(), { provider: "empero", model: "empero/otter-alpha" }, store([]));
    expect(check.ok).toBe(false);
    expect(!check.ok && check.reason).toContain("no key set");

    // A local endpoint with no key reference is fine: it has nothing to resolve.
    const local = checkRoleChoice(withProviders(), { provider: "nokey", model: "x" }, store([]));
    expect(local.ok).toBe(true);
  });

  test("an empty choice is refused", () => {
    expect(checkRoleChoice(withProviders(), {}, store([])).ok).toBe(false);
    expect(checkRoleChoice(withProviders(), { provider: "" }, store([])).ok).toBe(false);
  });

  test("declared models are the default first, without duplicates", () => {
    expect(declaredModels(withProviders(), "empero")).toEqual(["empero/otter-alpha", "empero/otter-beta"]);
    expect(declaredModels(withProviders(), "ghost")).toEqual([]);
  });
});

describe("the override file", () => {
  test("a missing file means the config default, and a broken one says so", () => {
    const path = rolesFile();
    expect(readRoleOverride(path)).toEqual({ override: {} });

    writeFileSync(path, "{ not json", "utf8");
    const broken = readRoleOverride(path);
    expect(broken.override).toEqual({});
    expect(broken.error).toContain("not valid JSON");

    const runtime = runtimeConfig(config({ overrides: { roles: path } }));
    expect(runtime.error).toContain("not valid JSON");
    expect(runtime.config.roles.chat?.model).toBe("stub/echo");
  });

  test("a valid choice replaces the role, and the fallback chain is kept", () => {
    const base = withProviders();
    const path = base.overrides.roles;
    writeRoleOverride(path, { chat: "empero/empero/otter-beta", updatedAt: "2026-12-11T16:00:00Z", by: "ui:keyboard" });

    const runtime = runtimeConfig(base, store(["EMPERO_API_KEY"]));
    expect(runtime.config.roles.chat?.model).toBe("empero/empero/otter-beta");
    expect(runtime.config.roles.chat?.fallback).toEqual(base.roles.chat?.fallback ?? []);
    expect(runtime.config.roles.worker?.model).toBe("stub/echo");
    expect(activeModel(base, "chat", store(["EMPERO_API_KEY"]))).toBe("empero/empero/otter-beta");
  });

  test("a choice that no longer validates is ignored with the reason, not applied", () => {
    const base = withProviders();
    writeRoleOverride(base.overrides.roles, { chat: "empero/empero/otter-beta" });

    // The key is gone: the choice cannot be used, so the config default answers.
    const runtime = runtimeConfig(base, store([]));
    expect(runtime.config.roles.chat?.model).toBe("stub/echo");
    expect(runtime.error).toContain("no key set");
  });
});

describe("an override file that cannot be trusted", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "eva-roles-bad-"));

  test("a hand-written file that names no provider is ignored, and the config model answers", () => {
    const path = join(dir(), "roles.json");
    writeFileSync(path, JSON.stringify({ chat: "not-a-provider/whatever", worker: "", summary: 42 }));
    const base = ConfigSchema.parse({
      roles: { chat: { model: "stub/echo" }, worker: { model: "stub/echo" } },
      overrides: { roles: path },
      providers: { stub: { kind: "stub", models: ["echo"] } },
    });
    const runtime = runtimeConfig(base);
    // The default is in force for every role, and the reason is kept.
    expect(runtime.config.roles.chat?.model).toBe("stub/echo");
    expect(runtime.config.roles.worker?.model).toBe("stub/echo");
    expect(runtime.error).toContain("not-a-provider");
    expect(activeModel(base, "chat")).toBe("stub/echo");
  });

  test("a file that is not JSON at all is ignored with the reason", () => {
    const path = join(dir(), "roles.json");
    writeFileSync(path, "this is not json {");
    const base = ConfigSchema.parse({
      roles: { chat: { model: "stub/echo" } },
      overrides: { roles: path },
      providers: { stub: { kind: "stub", models: ["echo"] } },
    });
    expect(activeModel(base, "chat")).toBe("stub/echo");
    expect(runtimeConfig(base).error).toContain("not valid JSON");
  });

  test("a bad write is refused before it lands, so the file on disk still stands", () => {
    const path = join(dir(), "roles.json");
    writeRoleOverride(path, { chat: "stub/echo" });
    expect(() => writeRoleOverride(path, { chat: "" })).toThrow(/empty chat role/);
    expect(() => writeRoleOverride(path, { chat: "no-slash" })).toThrow(/not provider\/model/);
    expect(() => writeRoleOverride(path, { chat: "/leading" })).toThrow(/not provider\/model/);
    // The refusal left the good file alone.
    expect(readRoleOverride(path).override.chat).toBe("stub/echo");
  });
});

describe("why a role cannot answer", () => {
  const base = (roles: Record<string, { model: string }>) =>
    ConfigSchema.parse({
      roles,
      providers: {
        stub: { kind: "stub", models: ["echo"] },
        deepseek: { kind: "openai-compatible", baseURL: "https://api.deepseek.example", models: ["deepseek-flash"], apiKey: "env:DEEPSEEK_API_KEY" },
      },
    });

  test("no model set names the file that should set one", () => {
    const config = base({ worker: { model: "stub/echo" } });
    expect(modelProblem(config, "chat")).toContain("no model is set for the chat role");
    expect(modelProblem(config, "worker")).toBeNull();
  });

  test("a role pointed at a provider the config does not have says so", () => {
    const config = base({ chat: { model: "ghost/model-x" } });
    expect(modelProblem(config, "chat")).toContain('there is no provider named "ghost"');
  });

  test("a role whose provider has no key says which key is missing", () => {
    delete process.env.DEEPSEEK_API_KEY;
    const config = base({ chat: { model: "deepseek/deepseek-flash" } });
    expect(modelProblem(config, "chat")).toContain("no key set for DEEPSEEK_API_KEY");
  });
});

describe("a provider the config does not spell out", () => {
  test("stub is built in, so a role on stub/echo is healthy and can be chosen", () => {
    const config = ConfigSchema.parse({
      roles: { chat: { model: "stub/echo" } },
      providers: { deepseek: { kind: "openai-compatible", baseURL: "https://api.deepseek.example", models: ["deepseek-flash"] } },
    });
    expect(providerEntry(config, "stub")).toMatchObject({ modelId: "echo", models: ["echo"] });
    expect(declaredModels(config, "stub")).toEqual(["echo"]);
    expect(checkRoleChoice(config, { provider: "stub" })).toEqual({ ok: true, ref: "stub/echo" });
    // The default config is not a problem to report on the page or the dashboard.
    expect(modelProblem(config, "chat")).toBeNull();
  });
});
