import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const repo = join(root, "..", "..");
const read = (path: string) => readFileSync(join(repo, path), "utf8");

const css = read("apps/ui/src/thread.css");
const block = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at) + 1);
};

/**
 * A message is a panel on the instrument, not a chat bubble: same edge, same
 * inset, a fill that says who is talking. These check the properties that the
 * look depends on, because each one is easy to lose in a later edit and none of
 * them is visible in a diff.
 */
describe("message panels", () => {
  test("every turn is wrapped in a panel labelled with its role", () => {
    const chat = read("apps/ui/src/chat.tsx");
    expect(chat).toContain('className="msg-panel"');
    expect(chat).toContain("data-role={turn.role}");
  });

  test("the panel cannot flicker while streaming", () => {
    // eva's panel fills the column from the first token, so a growing answer
    // never changes its width. Only his own message, which is never streamed,
    // is sized to its content.
    const base = block(".msg-panel");
    expect(base).toContain("width: 100%");
    expect(base).toContain("max-width: 70ch");
    const user = block('.msg-panel[data-role="user"]');
    expect(user).toContain("width: fit-content");
  });

  test("a block inside a message keeps its fill and drops its own edge", () => {
    const nested = block(
      '.msg-panel [data-streamdown="code-block"],\n.msg-panel pre,\n.msg-panel table'
    );
    expect(nested).toContain("border: 0");
    expect(css).toMatch(/\.msg-panel pre \{\n\s+background: rgba\(0, 0, 0/);
  });

  test("the words read from the left even when the panel sits right", () => {
    // The renderer's own class strings centre a heading, which inside a panel
    // that reads from the left looks like a mistake.
    expect(css).toMatch(/\.msg-panel h1[^{]*\{[^}]*text-align: left/);
  });

  test("no tails and no pill shapes", () => {
    expect(css).not.toMatch(/\.msg-panel[^}]*::after/);
    expect(css).not.toMatch(/\.msg-panel[^}]*border-radius:\s*(1[0-9]|[2-9][0-9])px/);
    expect(css).not.toMatch(/\.msg-panel[^}]*border-radius:\s*9999px/);
  });

  test("the approval card is never a message panel", () => {
    expect(read("apps/ui/src/controls.tsx")).not.toContain("msg-panel");
  });

  test("the card's controls carry the palette, not the old indigo", () => {
    const controls = read("apps/ui/src/controls.tsx");
    for (const stale of ["#5a4bd6", "#1b1740", "#cfc9ff", "#0d0d16", "#2a2a3c", "#8f95b3"]) {
      expect(controls).not.toContain(stale);
    }
    expect(controls).toContain("#E7A6B6");
  });
});
