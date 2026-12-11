/**
 * The proof command: which model it picks, what it says about the cost, and the
 * rendered file it leaves behind. The live call is not here: it needs a key.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema } from "@eva/config";
import { FileSecretStore } from "@eva/secrets";
import { markdownChecks, chooseTarget } from "../src/prove";
import { mergeProviders } from "../src/providers";

const dir = () => mkdtempSync(join(tmpdir(), "eva-prove-"));

const config = (roles: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  mergeProviders(
    ConfigSchema.parse({ roles, ...extra }),
    { providers: {} },
  ).config;

describe("the markdown a proof run has to produce", () => {
  test("the four shapes are recognised", () => {
    const answer = [
      "## What changed",
      "The transcript renders **markdown** and `inline code`.",
      "1. one",
      "2. two",
      "3. three",
      "```ts",
      "const a = 1;",
      "```",
    ].join("\n");
    expect(markdownChecks(answer)).toEqual([
      { name: "heading", ok: true },
      { name: "inline code", ok: true },
      { name: "numbered list", ok: true },
      { name: "fenced block", ok: true },
    ]);
  });

  test("a plain answer fails all four, rather than passing by accident", () => {
    expect(markdownChecks("it worked").every((check) => !check.ok)).toBe(true);
  });
});

describe("which model it proves", () => {
  test("the chat role, when it is a real model with a key", () => {
    const store = new FileSecretStore(dir());
    store.set("GROQ_API_KEY", "sk-test");
    const target = chooseTarget(config({ chat: { model: "groq/openai/gpt-oss-120b" } }), store);
    expect(target).toEqual({ ref: "groq/openai/gpt-oss-120b", provider: "groq" });
  });

  test("with the role still on the stub, the first keyed provider with a priced model", () => {
    const store = new FileSecretStore(dir());
    store.set("GROQ_API_KEY", "sk-test");
    const merged = config({ chat: { model: "stub/echo" } });
    // Discovery has not run here, so the provider's list is empty until a test
    // gives it one, which is exactly what the dashboard's refresh does.
    const withModels = {
      ...merged,
      providers: { ...merged.providers, groq: { ...merged.providers.groq!, models: ["openai/gpt-oss-120b"] } },
    };
    expect(chooseTarget(withModels, store)).toEqual({ ref: "groq/openai/gpt-oss-120b", provider: "groq" });
  });

  test("no key at all is one line that says where to paste it", () => {
    const target = chooseTarget(config({ chat: { model: "stub/echo" } }), new FileSecretStore(dir()));
    expect("reason" in target && target.reason).toContain("no provider has a key yet");
    expect("reason" in target && target.reason).toContain("eva ui");
  });

  test("a keyed provider with nothing priced says so instead of calling for free", () => {
    const store = new FileSecretStore(dir());
    store.set("OPENROUTER_API_KEY", "sk-test");
    const merged = config({ chat: { model: "stub/echo" } });
    const withModels = {
      ...merged,
      providers: {
        ...merged.providers,
        openrouter: { ...merged.providers.openrouter!, models: ["vendor/some-model"] },
      },
    };
    const target = chooseTarget(withModels, store);
    expect("reason" in target && target.reason).toContain("no priced model");
    expect("reason" in target && target.reason).toContain("subagents.prices");
  });
});
