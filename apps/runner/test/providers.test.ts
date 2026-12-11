/**
 * Providers as data: the catalog, the file, and which one wins.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema } from "@eva/config";
import { PROVIDER_CATALOG, keyNameFor } from "../src/catalog";
import { mergeProviders, priceOf, readProviderFile, writeProviderFile } from "../src/providers";

const dir = () => mkdtempSync(join(tmpdir(), "eva-providers-"));

const base = (overrides: Record<string, unknown> = {}) =>
  ConfigSchema.parse({
    roles: { chat: { model: "stub/echo" } },
    ...overrides,
  });

describe("the provider catalog", () => {
  test("covers the providers that matter, with a key name and a base URL", () => {
    for (const name of ["anthropic", "openai", "groq", "openrouter", "together", "deepseek", "ollama"]) {
      const entry = PROVIDER_CATALOG[name];
      expect(entry).toBeDefined();
      expect(entry?.baseURL).toStartWith("http");
    }
    // A local provider needs no key, and says so rather than asking for one.
    expect(PROVIDER_CATALOG.ollama?.keyName).toBe("");
    expect(PROVIDER_CATALOG.groq?.keyName).toBe("GROQ_API_KEY");
  });

  test("a custom provider's key name is derived, not asked for", () => {
    expect(keyNameFor("my-host")).toBe("MY_HOST_API_KEY");
    expect(keyNameFor("acme-2")).toBe("ACME_2_API_KEY");
  });
});

describe("the merge", () => {
  test("a catalog provider needs nothing but a key", () => {
    const merged = mergeProviders(base(), { providers: {} });
    expect(merged.config.providers.groq).toMatchObject({
      kind: "openai-compatible",
      baseURL: "https://api.groq.com/openai/v1",
      apiKey: "env:GROQ_API_KEY",
    });
    // It is there before any key exists: a provider with no key shows as missing,
    // it does not vanish from the dashboard.
    expect(merged.config.providers.groq?.models).toEqual([]);
  });

  test("the catalog's prices reach the spend table, so a ceiling can count them", () => {
    const merged = mergeProviders(base(), { providers: {} });
    expect(priceOf(merged.config, "groq/openai/gpt-oss-120b")).toEqual({ in: 0.33, out: 0.71 });
  });

  test("a provider added through the dashboard sits over the catalog", () => {
    const merged = mergeProviders(base(), {
      providers: {
        "my-host": { baseURL: "https://api.my-host.example/v1", models: ["fast-1"] },
      },
    });
    expect(merged.config.providers["my-host"]).toMatchObject({
      kind: "openai-compatible",
      baseURL: "https://api.my-host.example/v1",
      apiKey: "env:MY_HOST_API_KEY",
      models: ["fast-1"],
    });
  });

  test("the config file wins where it still declares something", () => {
    const config = base({
      providers: { groq: { kind: "openai-compatible", baseURL: "https://proxy.example/v1", models: ["x"] } },
    });
    const merged = mergeProviders(config, { providers: {} });
    expect(merged.config.providers.groq?.baseURL).toBe("https://proxy.example/v1");
    expect(merged.config.providers.groq?.models).toEqual(["x"]);
  });
});

describe("~/.eva/providers.json", () => {
  test("a missing file is the normal case", () => {
    expect(readProviderFile(join(dir(), "providers.json"))).toEqual({ file: { providers: {} } });
  });

  test("a hand-broken file is reported and ignored, not thrown", () => {
    const path = join(dir(), "providers.json");
    writeFileSync(path, "not json {");
    const read = readProviderFile(path);
    expect(read.file.providers).toEqual({});
    expect(read.error).toContain("not valid JSON");
  });

  test("entries that are not providers are skipped", () => {
    const path = join(dir(), "providers.json");
    writeFileSync(
      path,
      JSON.stringify({
        providers: {
          good: { baseURL: "https://api.good.example/v1" },
          "Bad Name": { baseURL: "https://api.bad.example/v1" },
          nokey: { baseURL: "not-a-url" },
        },
      }),
    );
    expect(Object.keys(readProviderFile(path).file.providers)).toEqual(["good"]);
  });

  test("a write round-trips and carries no key", () => {
    const path = join(dir(), "providers.json");
    writeProviderFile(path, { providers: { "my-host": { baseURL: "https://api.my-host.example/v1" } } });
    expect(readProviderFile(path).file.providers["my-host"]?.baseURL).toBe("https://api.my-host.example/v1");
    // The key is a reference in the config and a value in the keyring; the file
    // is not a place for either.
    expect(readFileSync(path, "utf8")).not.toContain("apiKey");
  });
});
