/**
 * The repository's own hygiene, checked rather than assumed.
 *
 * git does not support trailing comments in .gitignore: `dist/   # the binary`
 * is a pattern that matches a directory literally named that, so it matches
 * nothing. Both build paths were dead for exactly that reason, and the build
 * output showed up as untracked in his editor. This test fails if a comment ever
 * goes back onto a pattern line, and if the two build paths stop being ignored.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../../..");
const lines = readFileSync(join(root, ".gitignore"), "utf8")
  .split("\n")
  .map((line) => line.trimEnd())
  .filter((line) => line.length > 0 && !line.startsWith("#"));

/** The subset of gitignore syntax this repo uses: anchors, directories, stars. */
const matches = (pattern: string, path: string): boolean => {
  const dirOnly = pattern.endsWith("/");
  const anchored = pattern.startsWith("/");
  const body = pattern.replace(/^\//, "").replace(/\/$/, "");
  const regex = new RegExp(`^${body.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*")}${dirOnly ? "(/.*)?$" : "$"}`);
  if (regex.test(path)) return true;
  return !anchored && path.split("/").some((part) => regex.test(part));
};

describe(".gitignore", () => {
  test("no pattern carries a trailing comment, which git reads as part of the pattern", () => {
    const offenders = lines.filter((line) => /\s#/.test(line));
    expect(offenders).toEqual([]);
  });

  test("the two build outputs are actually ignored", () => {
    const ignored = ["dist/eva-runner", "apps/ui/dist/page.js", "apps/ui/dist/build.json"];
    for (const path of ignored) {
      expect(lines.some((pattern) => matches(pattern, path))).toBe(true);
    }
  });

  test("the sources they are built from are not ignored", () => {
    const kept = ["apps/ui/src/chat.tsx", "apps/ui/page.html", "apps/runner/src/index.ts", "dist-not/a.ts"];
    for (const path of kept) {
      expect(lines.some((pattern) => matches(pattern, path))).toBe(false);
    }
  });
});
