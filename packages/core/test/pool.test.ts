import { describe, expect, test } from "bun:test";
import {
  PoolExhausted,
  createPool,
  isThrottle,
  poolFor,
  poolReport,
  pooledFetch,
  resetPools,
  retryAfterMs,
  transportFor,
} from "../src/pool";

const json = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const auth = (key: string) => ({ authorization: `Bearer ${key}` });

describe("the key pool", () => {
  test("a 429 moves to the next key, and the run does not fail", async () => {
    const pool = createPool("groq", ["GROQ_KEY_1", "GROQ_KEY_2"]);
    const used: string[] = [];
    const transport = async (_input: string | URL | Request, init?: RequestInit) => {
      const key = new Headers(init?.headers).get("authorization") ?? "";
      used.push(key);
      return key.endsWith("KEY_1") ? json(429) : json(200, { ok: true });
    };
    const call = pooledFetch(pool, { fetch: transport, keyOf: (name) => `sk-${name}`, auth });
    const response = await call("https://api.test/v1/chat", { method: "POST", body: "{}" });
    expect(response.status).toBe(200);
    expect(used).toEqual(["Bearer sk-GROQ_KEY_1", "Bearer sk-GROQ_KEY_2"]);
  });

  test("the throttled key cools down and is skipped until its time is up", async () => {
    let clock = 1_000;
    const pool = createPool("groq", ["A", "B"], { now: () => clock, cooldownMs: 30_000 });
    pool.cool("A", { reason: "429" });
    expect(pool.pick()?.name).toBe("B");
    expect(pool.report()).toEqual([
      { name: "A", state: "cooling", readyInMs: 30_000, reason: "429" },
      { name: "B", state: "ready", readyInMs: 0 },
    ]);
    clock += 29_999;
    expect(pool.pick()?.name).toBe("B");
    clock += 1;
    expect(pool.pick()?.name).toBe("A");
  });

  test("every key cooling fails with the pool's reason and each key, not a provider error", async () => {
    const pool = createPool("groq", ["A", "B"], { cooldownMs: 20_000 });
    const call = pooledFetch(pool, {
      fetch: async () => json(429),
      keyOf: (name) => name,
      auth,
    });
    const failure = await call("https://api.test/v1/chat").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PoolExhausted);
    const error = failure as PoolExhausted;
    expect(error.message).toContain("every key for groq is cooling down");
    expect(error.message).toContain("A back in 20s");
    expect(error.message).toContain("B back in 20s");
    expect(error.slots.map((slot) => slot.name)).toEqual(["A", "B"]);
  });

  test("a quota error sent with a 400 rotates too, and a plain 400 does not", async () => {
    const quota = createPool("openai", ["A", "B"]);
    const seen: string[] = [];
    const call = pooledFetch(quota, {
      fetch: async (_input, init) => {
        const key = new Headers(init?.headers).get("authorization") ?? "";
        seen.push(key);
        return key.endsWith("A") ? json(400, { error: { code: "insufficient_quota" } }) : json(200);
      },
      keyOf: (name) => name,
      auth,
    });
    expect((await call("https://api.test/v1/chat")).status).toBe(200);
    expect(seen).toHaveLength(2);

    const plain = createPool("openai", ["A", "B"]);
    const failed = await pooledFetch(plain, {
      fetch: async () => json(400, { error: { message: "bad request" } }),
      keyOf: (name) => name,
      auth,
    })("https://api.test/v1/chat");
    expect(failed.status).toBe(400);
    expect(plain.report()[0]?.state).toBe("ready");
  });

  test("a provider's Retry-After is honoured, and a hostile one is capped", () => {
    expect(retryAfterMs("42")).toBe(42_000);
    expect(retryAfterMs(null)).toBeUndefined();
    expect(isThrottle(429, "")).toBe(true);
    expect(isThrottle(400, '{"error":{"code":"insufficient_quota"}}')).toBe(true);
    expect(isThrottle(500, "quota")).toBe(false);
    let clock = 0;
    const pool = createPool("x", ["A"], { now: () => clock, maxCooldownMs: 60_000 });
    pool.cool("A", { forMs: 86_400_000 });
    clock = 59_999;
    expect(pool.pick()).toBeNull();
    clock = 60_000;
    expect(pool.pick()?.name).toBe("A");
  });

  test("a healthy answer clears the slot's history", async () => {
    const pool = createPool("groq", ["A", "B"]);
    pool.cool("A", { reason: "429" });
    pool.ok("A");
    expect(pool.report()[0]).toEqual({ name: "A", state: "ready", readyInMs: 0 });
  });

  test("the auth header a provider wants is the one that is sent", async () => {
    const pool = createPool("anthropic", ["ANTHROPIC_KEY_1"]);
    let header: string | null | undefined = null;
    await pooledFetch(pool, {
      fetch: async (_input, init) => {
        header = new Headers(init?.headers).get("x-api-key");
        return json(200);
      },
      keyOf: (name) => `sk-ant-${name}`,
      auth: (key) => ({ "x-api-key": key }),
    })("https://api.anthropic.com/v1/messages");
    expect(header ?? "").toBe("sk-ant-ANTHROPIC_KEY_1");
  });
});

describe("the pool registry", () => {
  test("a provider with one key gets no transport; with two it gets a pool that is kept", () => {
    resetPools();
    const read = (name: string) => `sk-${name}`;
    expect(transportFor("groq", { keys: ["GROQ_KEY_1"] }, read)).toBeUndefined();
    expect(transportFor("groq", {}, read)).toBeUndefined();
    const pooled = transportFor("groq", { keys: ["GROQ_KEY_1", "GROQ_KEY_2"] }, read);
    expect(pooled).toBeDefined();
    // The same pool comes back, so a cooldown is not forgotten between calls.
    expect(poolFor("groq", ["GROQ_KEY_1", "GROQ_KEY_2"])).toBe(poolFor("groq", ["GROQ_KEY_1", "GROQ_KEY_2"]));
    poolFor("groq", ["GROQ_KEY_1", "GROQ_KEY_2"]).cool("GROQ_KEY_1", { reason: "429" });
    expect(poolReport().groq?.[0]).toMatchObject({ name: "GROQ_KEY_1", state: "cooling", reason: "429" });
    resetPools();
  });

  test("the pooled transport sends the header the provider's kind wants", async () => {
    resetPools();
    const sent: Array<string | null> = [];
    const transport = transportFor(
      "anthropic",
      { keys: ["ANTHROPIC_KEY_1", "ANTHROPIC_KEY_2"], kind: "anthropic" },
      (name) => `sk-ant-${name}`,
      {
        fetch: async (_input, init) => {
          sent.push(new Headers(init?.headers).get("x-api-key"));
          return new Response("{}", { status: 200 });
        },
      },
    );
    await transport?.("https://api.anthropic.com/v1/messages");
    expect(sent).toEqual(["sk-ant-ANTHROPIC_KEY_1"]);
    resetPools();
  });
});
