/**
 * How long to wait when a provider says "not now".
 *
 * A rate limit is the one provider failure that time fixes. The old loop fired
 * every model in the chain back to back, which cannot clear a limit that asks
 * for sixty seconds: three attempts in two seconds is the same as one. So a
 * rate limit is read for the wait the provider asked for, and that wait is
 * honoured up to a cap, because a run that sits for ten minutes is also a lie
 * about being alive.
 *
 * Everything here is a guess about a provider's prose only when nothing
 * structured is available; the structured field wins when it exists.
 */

/** No single wait may run longer than this. Past it the run ends and says so. */
export const MAX_RETRY_WAIT_MS = 30_000;

/** What to wait when a provider is clearly limiting but named no number. */
export const DEFAULT_RATE_LIMIT_WAIT_MS = 5_000;

const NUM = String.raw`(\d+(?:\.\d+)?)`;

/** "retry after 60s", "try again in 20s", "wait 1.5 seconds", "retry-after: 60". */
function fromText(text: string): number | null {
  const patterns = [
    new RegExp(String.raw`retry[- ]after[:\s]*${NUM}\s*(ms|s|sec|secs|seconds?)?`, "i"),
    new RegExp(String.raw`try again in\s*${NUM}\s*(ms|s|sec|secs|seconds?)?`, "i"),
    new RegExp(String.raw`wait\s*${NUM}\s*(ms|s|sec|secs|seconds?)`, "i"),
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (!match) continue;
    const value = Number(match[1]);
    if (!Number.isFinite(value) || value < 0) continue;
    const unit = (match[2] ?? "s").toLowerCase();
    return unit === "ms" ? value : value * 1000;
  }
  return null;
}

/**
 * The wait a failure asks for, or null when waiting would not help.
 *
 * Null is the important answer: a bad key, a wrong base URL or a model that does
 * not exist are not fixed by sleeping, and they go straight to the next provider.
 */
export function retryWaitMs(error: unknown): number | null {
  if (error === null || error === undefined) return null;
  if (typeof error === "object") {
    const fields = error as Record<string, unknown>;
    // The AI SDK parses the header into this field when the provider sent one.
    const direct = fields.retryAfterMs;
    if (typeof direct === "number" && Number.isFinite(direct) && direct >= 0) return direct;

    const headers = fields.responseHeaders as Record<string, string> | undefined;
    const header = headers?.["retry-after"] ?? headers?.["Retry-After"];
    if (typeof header === "string" && header.trim() !== "") {
      const seconds = Number(header);
      if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
      const at = Date.parse(header);
      if (!Number.isNaN(at)) return Math.max(0, at - Date.now());
    }

    const message = typeof fields.message === "string" ? fields.message : "";
    const structured = fromText(message);
    if (structured !== null) return structured;

    const status = fields.statusCode ?? fields.status;
    const limited =
      status === 429 ||
      /rate.?limit|too many requests|quota exceeded|overloaded|\b429\b/i.test(message);
    if (limited) return DEFAULT_RATE_LIMIT_WAIT_MS;
    if (message === "") return null;
    return null;
  }
  return fromText(String(error));
}

/** How long the run will actually wait: what was asked for, capped. */
export function plannedWaitMs(askedMs: number): number {
  return Math.max(0, Math.min(askedMs, MAX_RETRY_WAIT_MS));
}
