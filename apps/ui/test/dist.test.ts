import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sourceHashes } from "../scripts/stamp";

const root = join(import.meta.dir, "..");

/**
 * The page serves its built bundles from apps/ui/dist, which is committed,
 * because the page has no build step at run time. This is the guard on that
 * trade: a bundle that no longer matches its sources would ship a page that
 * renders yesterday's code, and a missing bundle would ship a page that renders
 * nothing at all.
 */
describe("the bundles the page serves", () => {
  const bundles = ["page.js", "thread.css"];

  test("every bundle is in the repo", () => {
    const missing = bundles.filter((name) => !existsSync(join(root, "dist", name)));
    expect(missing).toEqual([]);
  });

  test("the bundles match the sources they were built from", () => {
    const stampPath = join(root, "dist", "build.json");
    expect(existsSync(stampPath)).toBe(true);
    const stamp = JSON.parse(readFileSync(stampPath, "utf8")) as { sources: Record<string, string> };
    // Recompute rather than trust the stamp: this is the drift check.
    expect(sourceHashes()).toEqual(stamp.sources);
  });
});
