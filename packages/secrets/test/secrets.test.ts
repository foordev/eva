import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSecretStore, resolveKeyRef, SecretError } from "../src/index";

const store = () => new FileSecretStore(mkdtempSync(join(tmpdir(), "eva-secrets-")));

describe("the file store", () => {
  test("round-trips a value and lists names only", () => {
    const s = store();
    s.set("OPENAI_API_KEY", "sk-test-value-123");
    expect(s.get("OPENAI_API_KEY")).toBe("sk-test-value-123");
    expect(s.has("OPENAI_API_KEY")).toBe(true);
    expect(s.list()).toEqual(["OPENAI_API_KEY"]);
  });

  test("the value is not readable in the file on disk", () => {
    const s = store();
    s.set("GITHUB_TOKEN", "ghp_supersecretvalue");
    const raw = readFileSync(s.where(), "utf8");
    expect(raw).not.toContain("ghp_supersecretvalue");
    expect(raw).not.toContain("GITHUB_TOKEN");
  });

  test("a delete really removes it, and an empty value is refused", () => {
    const s = store();
    s.set("A_KEY", "value-here");
    s.delete("A_KEY");
    expect(s.has("A_KEY")).toBe(false);
    expect(() => s.set("B_KEY", "")).toThrow(SecretError);
    expect(() => s.set("bad name", "x")).toThrow(SecretError);
  });
});

describe("resolving a key reference", () => {
  test("env: reads the environment first, then the store", () => {
    const s = store();
    process.env.EVA_SECRETS_TEST_KEY = "from-env";
    expect(resolveKeyRef("env:EVA_SECRETS_TEST_KEY", "test", s)).toBe("from-env");
    delete process.env.EVA_SECRETS_TEST_KEY;
    s.set("EVA_SECRETS_TEST_KEY", "from-store");
    expect(resolveKeyRef("env:EVA_SECRETS_TEST_KEY", "test", s)).toBe("from-store");
    s.delete("EVA_SECRETS_TEST_KEY");
    expect(() => resolveKeyRef("env:EVA_SECRETS_TEST_KEY", "test", s)).toThrow(/eva secret set/);
  });

  test("keyring: reads the store only, and a literal is refused", () => {
    const s = store();
    s.set("ONLY_KEYRING", "stored-value");
    expect(resolveKeyRef("keyring:ONLY_KEYRING", "test", s)).toBe("stored-value");
    expect(() => resolveKeyRef("keyring:MISSING", "test", s)).toThrow(/keyring/);
    expect(() => resolveKeyRef("sk-literal-value", "test", s)).toThrow(/never the key itself/);
  });
});
