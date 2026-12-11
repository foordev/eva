import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sourceHashes, versionOf } from "../bundle";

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

  test("the bundle carries the version the page will be served with", () => {
    const stamp = JSON.parse(readFileSync(join(root, "dist", "build.json"), "utf8")) as { version: string };
    // The page compares these two at load time and refuses to run a mismatch, so
    // a bundle rebuilt without the stamp (or the reverse) has to fail here first.
    expect(readFileSync(join(root, "dist", "page.js"), "utf8")).toContain(stamp.version);
    expect(versionOf(sourceHashes(root))).toBe(stamp.version);
  });

  test("the bundles match the sources they were built from", () => {
    const stampPath = join(root, "dist", "build.json");
    expect(existsSync(stampPath)).toBe(true);
    const stamp = JSON.parse(readFileSync(stampPath, "utf8")) as { sources: Record<string, string> };
    // Recompute rather than trust the stamp: this is the drift check.
    expect(sourceHashes(root)).toEqual(stamp.sources);
  });
});
