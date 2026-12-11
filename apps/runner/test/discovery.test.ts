/**
 * Discovery, with no network: the fetch is injected, so every branch is a test
 * rather than a live call to somebody's API.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema } from "@eva/config";
import { FileSecretStore } from "@eva/secrets";
import { mergeProviders } from "../src/providers";
import { readModelCache, withDiscoveredModels } from "../src/discovery";

const dir = () => mkdtempSync(join(tmpdir(), "eva-discovery-"));

const configWith = (providers: Record<string, unknown>) =>
  mergeProviders(
    ConfigSchema.parse({ roles: { chat: { model: "stub/echo" } }, providers }),
    { providers: {} },
  ).config;

const fakeFetch = (answer: Record<string, string[] | number>) => {
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const host = new URL(url).host;
    const result = answer[host];
    if (typeof result === "number") return new Response("nope", { status: result });
    if (!result) return new Response("{}", { status: 200 });
    return new Response(JSON.stringify({ data: result.map((id) => ({ id })) }), { status: 200 });
  }) as unknown as typeof fetch;
  return { impl, calls };
};

const storeWith = (name: string, value: string) => {
  const store = new FileSecretStore(dir());
  store.set(name, value);
  return store;
};

describe("model discovery", () => {
  test("asks the provider and uses what it answers", async () => {
    const store = storeWith("GROQ_API_KEY", "sk-test");
    const config = configWith({});
    const { impl, calls } = fakeFetch({ "api.groq.com": ["openai/gpt-oss-120b", "openai/gpt-oss-20b"] });
    const found = await withDiscoveredModels(config, { store, path: join(dir(), "models.json"), fetch: impl });
    expect(found.config.providers.groq?.models).toEqual(["openai/gpt-oss-120b", "openai/gpt-oss-20b"]);
    expect(calls.some((url) => url.includes("api.groq.com") && url.endsWith("/models"))).toBe(true);
  });

  test("a provider with no key is not asked at all", async () => {
    const store = new FileSecretStore(dir());
    const { impl, calls } = fakeFetch({ "api.groq.com": ["x"] });
    const found = await withDiscoveredModels(configWith({}), { store, path: join(dir(), "models.json"), fetch: impl });
    // Nothing is asked for a keyed provider that has no key. (A local provider
    // like ollama is asked, because it needs none.)
    expect(calls.filter((url) => url.includes("api.groq.com"))).toEqual([]);
    // And it is still there, with nothing to offer yet.
    expect(found.config.providers.groq?.models).toEqual([]);
  });

  test("a failure falls back to the cache, and says which list it is showing", async () => {
    const store = storeWith("GROQ_API_KEY", "sk-test");
    const path = join(dir(), "models.json");
    const first = fakeFetch({ "api.groq.com": ["model-a"] });
    await withDiscoveredModels(configWith({}), { store, path, fetch: first.impl });
    expect(readModelCache(path).groq?.models).toEqual(["model-a"]);

    // Now the provider is down, and the cache is older than the ttl.
    const down = fakeFetch({ "api.groq.com": 503 });
    const found = await withDiscoveredModels(configWith({}), {
      store,
      path,
      fetch: down.impl,
      refresh: true,
    });
    expect(found.config.providers.groq?.models).toEqual(["model-a"]);
    expect(found.notes.groq).toContain("503");
    expect(found.notes.groq).toContain("showing the list from");
  });

  test("a fresh cache means no call at all", async () => {
    const store = storeWith("GROQ_API_KEY", "sk-test");
    const path = join(dir(), "models.json");
    const first = fakeFetch({ "api.groq.com": ["model-a"] });
    await withDiscoveredModels(configWith({}), { store, path, fetch: first.impl });

    const second = fakeFetch({ "api.groq.com": ["model-b"] });
    const found = await withDiscoveredModels(configWith({}), { store, path, fetch: second.impl });
    expect(second.calls.filter((url) => url.includes("api.groq.com"))).toEqual([]);
    expect(found.config.providers.groq?.models).toEqual(["model-a"]);
  });

  test("refresh asks again even when the cache is fresh", async () => {
    const store = storeWith("GROQ_API_KEY", "sk-test");
    const path = join(dir(), "models.json");
    await withDiscoveredModels(configWith({}), { store, path, fetch: fakeFetch({ "api.groq.com": ["old"] }).impl });
    const second = fakeFetch({ "api.groq.com": ["new"] });
    const found = await withDiscoveredModels(configWith({}), { store, path, fetch: second.impl, refresh: true });
    expect(found.config.providers.groq?.models).toEqual(["new"]);
  });

  test("no cache and a dead provider leaves the declared ids, and says why", async () => {
    const store = storeWith("MY_HOST_API_KEY", "sk-test");
    const config = configWith({
      "my-host": { kind: "openai-compatible", baseURL: "https://api.my-host.example/v1", models: ["declared-1"] },
    });
    const down = fakeFetch({ "api.my-host.example": 401 });
    const found = await withDiscoveredModels(config, { store, path: join(dir(), "models.json"), fetch: down.impl });
    expect(found.config.providers["my-host"]?.models).toEqual(["declared-1"]);
    expect(found.notes["my-host"]).toContain("401");
    expect(found.notes["my-host"]).toContain("declares in eva.config.ts");
  });
});

describe("what a provider says each model can do", () => {
  test("is kept with the model list, so an image check needs no network", async () => {
    const body = {
      data: [
        { id: "text-only", architecture: { input_modalities: ["text"] }, supported_parameters: ["stream"] },
        { id: "vision", architecture: { input_modalities: ["text", "image"] }, supported_parameters: ["tools", "stream"] },
      ],
    };
    const dir = mkdtempSync(join(tmpdir(), "eva-caps-"));
    const config = mergeProviders(
      ConfigSchema.parse({
        roles: { chat: { model: "stub/echo" } },
        providers: { probe: { kind: "openai-compatible", baseURL: "https://api.test/v1", apiKey: "env:PROBE_KEY" } },
      }),
      { providers: {} },
    ).config;
    process.env.PROBE_KEY = "sk-test";
    const found = await withDiscoveredModels(config, {
      path: join(dir, "models.json"),
      store: new FileSecretStore(mkdtempSync(join(tmpdir(), "eva-caps-store-"))),
      fetch: (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch,
    });
    const cache = JSON.parse(readFileSync(join(dir, "models.json"), "utf8")) as Record<
      string,
      { models: string[]; caps?: Record<string, Record<string, string>> }
    >;
    expect(cache.probe?.models).toEqual(["text-only", "vision"]);
    expect(cache.probe?.caps?.["text-only"]).toEqual({ images: "no", tools: "no", streaming: "yes" });
    expect(cache.probe?.caps?.vision).toEqual({ images: "yes", tools: "yes", streaming: "yes" });
    expect(found.asked).toContain("probe");
    delete process.env.PROBE_KEY;
  });
});
