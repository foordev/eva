import { describe, expect, test } from "bun:test";
import { DEFAULT_RATE_LIMIT_WAIT_MS, MAX_RETRY_WAIT_MS, plannedWaitMs, retryWaitMs } from "../src/retry";

describe("the wait a provider asks for", () => {
  test("the SDK's parsed field wins", () => {
    expect(retryWaitMs({ retryAfterMs: 1500, message: "retry after 60s" })).toBe(1500);
  });

  test("the header is read in seconds", () => {
    expect(retryWaitMs({ responseHeaders: { "retry-after": "12" }, message: "nope" })).toBe(12_000);
  });

  test("the header can be a date", () => {
    const at = new Date(Date.now() + 4_000).toUTCString();
    const wait = retryWaitMs({ responseHeaders: { "retry-after": at } });
    expect(wait).toBeGreaterThan(2_000);
    expect(wait).toBeLessThanOrEqual(4_000);
  });

  test("the message is read when nothing structured is there", () => {
    expect(retryWaitMs(new Error("provider said no: rate limit exceeded, retry after 60s"))).toBe(60_000);
    expect(retryWaitMs(new Error("Rate limit reached, please try again in 20s"))).toBe(20_000);
    expect(retryWaitMs(new Error("wait 1.5 seconds"))).toBe(1_500);
    expect(retryWaitMs(new Error("retry-after: 250ms"))).toBe(250);
  });

  test("a limit with no number still waits, a plain failure does not", () => {
    expect(retryWaitMs({ statusCode: 429, message: "Too Many Requests" })).toBe(DEFAULT_RATE_LIMIT_WAIT_MS);
    expect(retryWaitMs(new Error("401 Unauthorized: bad key"))).toBeNull();
    expect(retryWaitMs(new Error("model not found"))).toBeNull();
    expect(retryWaitMs(null)).toBeNull();
  });

  test("the wait is capped, and the cap is the only thing that shrinks it", () => {
    expect(MAX_RETRY_WAIT_MS).toBe(30_000);
    expect(plannedWaitMs(60_000)).toBe(MAX_RETRY_WAIT_MS);
    expect(plannedWaitMs(1_200)).toBe(1_200);
    expect(plannedWaitMs(-5)).toBe(0);
  });
});
