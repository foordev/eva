/**
 * A pool of keys for one provider.
 *
 * One key per provider was the assumption behind every rate limit we hit: the
 * run fails, and the failure reads like a provider outage. A pool is the same
 * provider with several keys, tried in order, where a key that answers 429 or a
 * quota error cools down for a while instead of failing the run.
 *
 * Three rules shape it:
 *
 *   - the keys are names, never values. A slot holds a secret *name*, and the
 *     value is read at the moment of the call, so nothing here can print a key;
 *   - a slot that is cooling is skipped until its time is up, and the reason and
 *     the moment are kept, so the dashboard can say why;
 *   - when every slot is cooling, the error names the pool and each key with its
 *     reason and when it comes back. A generic provider error at that point is
 *     the thing this module exists to prevent.
 *
 * The clock and the transport are injectable, so the behaviour is tested with no
 * network and no waiting.
 */

export type SlotState = "ready" | "cooling";

export type Slot = {
  /** The secret name. Never the value. */
  name: string;
  state: SlotState;
  /** When it is allowed again, as a clock value. */
  readyAt: number;
  /** Why it is cooling, in the provider's own words where there were any. */
  reason?: string;
  /** How many times in a row it has been throttled. */
  hits: number;
};

export type SlotReport = { name: string; state: SlotState; readyInMs: number; reason?: string };

export type KeyPool = {
  provider: string;
  slots: Slot[];
  /** The first slot that is ready, or null when they are all cooling. */
  pick(now?: number): Slot | null;
  /** Put a slot to sleep, with the reason it was throttled. */
  cool(name: string, options?: { forMs?: number; reason?: string; now?: number }): void;
  /** A slot answered: it is healthy again. */
  ok(name: string): void;
  /** What the dashboard shows. Names and states, never values. */
  report(now?: number): SlotReport[];
};

export class PoolExhausted extends Error {
  readonly provider: string;
  readonly slots: SlotReport[];
  constructor(provider: string, slots: SlotReport[]) {
    const detail = slots
      .map((slot) => `${slot.name} back in ${Math.max(1, Math.round(slot.readyInMs / 1000))}s${slot.reason ? ` (${slot.reason})` : ""}`)
      .join(", ");
    super(`every key for ${provider} is cooling down: ${detail}`);
    this.name = "PoolExhausted";
    this.provider = provider;
    this.slots = slots;
  }
}

export type PoolOptions = {
  now?: () => number;
  /** How long a throttled key sleeps when the provider does not say. */
  cooldownMs?: number;
  /** The ceiling on a provider's own Retry-After, so a hostile header cannot park a key for a day. */
  maxCooldownMs?: number;
};

export function createPool(provider: string, keyNames: string[], options: PoolOptions = {}): KeyPool {
  const now = options.now ?? Date.now;
  const cooldown = options.cooldownMs ?? 60_000;
  const ceiling = options.maxCooldownMs ?? 15 * 60_000;
  const slots: Slot[] = keyNames.map((name) => ({ name, state: "ready", readyAt: 0, hits: 0 }));

  return {
    provider,
    slots,
    pick(at = now()) {
      for (const slot of slots) {
        if (slot.readyAt <= at) {
          slot.state = "ready";
          return slot;
        }
        slot.state = "cooling";
      }
      return null;
    },
    cool(name, cool = {}) {
      const slot = slots.find((entry) => entry.name === name);
      if (!slot) return;
      const at = cool.now ?? now();
      const wait = Math.min(ceiling, Math.max(1_000, cool.forMs ?? cooldown * Math.max(1, slot.hits + 1)));
      slot.state = "cooling";
      slot.hits += 1;
      slot.readyAt = at + wait;
      slot.reason = cool.reason;
    },
    ok(name) {
      const slot = slots.find((entry) => entry.name === name);
      if (!slot) return;
      slot.state = "ready";
      slot.readyAt = 0;
      slot.hits = 0;
      delete slot.reason;
    },
    report(at = now()) {
      return slots.map((slot) => ({
        name: slot.name,
        state: slot.readyAt <= at ? "ready" : "cooling",
        readyInMs: Math.max(0, slot.readyAt - at),
        ...(slot.reason ? { reason: slot.reason } : {}),
      }));
    },
  };
}

/** A 429, or the quota/rate-limit error a provider sends with another status. */
export function isThrottle(status: number, body: string): boolean {
  if (status === 429) return true;
  if (status !== 400 && status !== 403 && status !== 402) return false;
  return /quota|rate.?limit|too many requests|insufficient_quota|exceeded your current/i.test(body);
}

/** Retry-After, in milliseconds, from either form the header allows. */
export function retryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

export type PooledFetchOptions = {
  /** The transport. Injected by the tests; defaults to the platform fetch. */
  fetch?: PooledFetch;
  /** The value for a slot's secret name. Read at call time, never stored. */
  keyOf: (name: string) => string;
  /** The header a provider wants. OpenAI-compatible and Anthropic differ. */
  auth: (key: string) => Record<string, string>;
  now?: () => number;
  cooldownMs?: number;
};

/**
 * Wrap a transport so a throttled key is not a failed run: the next key in the
 * pool is tried with the same request, and only when every key is cooling does
 * the call fail, with `PoolExhausted` and every key's reason.
 */
export type PooledFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export function pooledFetch(pool: KeyPool, options: PooledFetchOptions): PooledFetch {
  const inner: PooledFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;

  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const base = new Headers(
      init?.headers ?? (typeof input === "object" && "headers" in input ? (input as Request).headers : undefined),
    );
    for (let attempt = 0; attempt < pool.slots.length; attempt += 1) {
      const slot = pool.pick(now());
      if (!slot) break;
      const headers = new Headers(base);
      for (const [name, value] of Object.entries(options.auth(options.keyOf(slot.name)))) headers.set(name, value);
      const response = await inner(input, { ...init, headers });
      if (response.status !== 429) {
        const body = await response.clone().text().catch(() => "");
        if (!isThrottle(response.status, body)) {
          pool.ok(slot.name);
          return response;
        }
      }
      const wait = retryAfterMs(response.headers.get("retry-after"));
      pool.cool(slot.name, {
        ...(wait !== undefined ? { forMs: wait } : {}),
        reason: `${response.status} ${response.statusText || "throttled"}`.trim(),
        now: now(),
      });
    }
    throw new PoolExhausted(pool.provider, pool.report(now()));
  };
}

/**
 * One pool per provider for the life of the process.
 *
 * The cooldown is the point: a pool rebuilt on every call would forget that a
 * key was throttled a second ago and hit it again, which is how a rate limit
 * becomes a ban. So the registry is module-level, keyed by provider, and rebuilt
 * only when the set of key names changes.
 */
const registry = new Map<string, KeyPool>();

export function poolFor(provider: string, keyNames: string[], options: PoolOptions = {}): KeyPool {
  const existing = registry.get(provider);
  if (existing && existing.slots.map((slot) => slot.name).join(",") === keyNames.join(",")) return existing;
  const pool = createPool(provider, keyNames, options);
  registry.set(provider, pool);
  return pool;
}

/** Every pool's slots, for the dashboard. Names and states, never values. */
export function poolReport(): Record<string, SlotReport[]> {
  const out: Record<string, SlotReport[]> = {};
  for (const [provider, pool] of registry) out[provider] = pool.report();
  return out;
}

/** The tests use this; nothing in the product does. */
export function resetPools(): void {
  registry.clear();
}

export type TransportOptions = {
  store?: { get(name: string): string | undefined };
  /** The transport under the pool. Injected by the tests. */
  fetch?: PooledFetch;
  now?: () => number;
  cooldownMs?: number;
};

/**
 * The transport for one provider: a plain fetch when there is one key, and a
 * pooling one when there are several. Both the model call and discovery use it,
 * so a throttled key is rotated out of the way in either path.
 */
export function transportFor(
  provider: string,
  entry: { keys?: string[]; kind?: string },
  read: (name: string) => string,
  options: TransportOptions = {},
): PooledFetch | undefined {
  const names = entry.keys ?? [];
  if (names.length < 2) return undefined;
  const pool = poolFor(provider, names, {
    ...(options.now ? { now: options.now } : {}),
    ...(options.cooldownMs ? { cooldownMs: options.cooldownMs } : {}),
  });
  return pooledFetch(pool, {
    keyOf: read,
    auth:
      entry.kind === "anthropic"
        ? (key) => ({ "x-api-key": key })
        : (key) => ({ authorization: `Bearer ${key}` }),
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
}
