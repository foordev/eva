import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConfigError,
  ConfigSchema,
  expandHome,
  loadConfig,
  parseModelRef,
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
    expect(parseModelRef("anthropic/claude-sonnet-4-5")).toEqual({
      provider: "anthropic",
      modelId: "claude-sonnet-4-5",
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
