import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const repo = join(root, "..", "..");
const read = (path: string) => readFileSync(join(repo, path), "utf8");

/**
 * The face is the presence, and the rule that keeps it honest is that every
 * state the runner can send has a look of its own. A state that falls through
 * to the previous face is the same lie as a calm orb over a blocked run, so the
 * two lists are checked against each other rather than by eye.
 */
describe("the face", () => {
  test("draws every state the runner can send, and no state it cannot", () => {
    const union = read("apps/runner/src/page.ts").match(/export type UiState =([\s\S]*?);/)?.[1] ?? "";
    expect(union).not.toBe("");
    const runner = [...union.matchAll(/"([a-z_]+)"/g)].map((match) => match[1]).sort();
    const face = [...read("apps/ui/face.js").matchAll(/^ {4}"([a-z_]+)",$/gm)]
      .map((match) => match[1])
      .sort();
    expect(face).toEqual(runner);
  });

  test("every state that changes the palette has its own rule", () => {
    const css = read("apps/ui/face.css");
    for (const state of ["listening", "thinking", "waiting_approval", "error", "offline"]) {
      expect(css).toContain(`[data-state="${state}"]`);
    }
  });

  test("the page loads the face, and the orb is gone", () => {
    const html = read("apps/ui/page.html");
    expect(html).toContain('id="face"');
    expect(html).toContain('src="/face.js"');
    expect(html).toContain('href="/face.css"');
    expect(html).not.toContain("orb");
    const routes = read("apps/runner/src/page.ts");
    expect(routes).toContain('"/face.js": "face.js"');
    expect(routes).toContain('"/face.css": "face.css"');
  });

  test("with motion turned off it is drawn once and does not move", () => {
    expect(read("apps/ui/face.js")).toContain('matchMedia("(prefers-reduced-motion: reduce)")');
    expect(read("apps/ui/face.css")).toContain("@media (prefers-reduced-motion: reduce)");
  });
});
