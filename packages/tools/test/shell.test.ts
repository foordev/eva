import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runShell } from "../src/index";

const ctx = { workspaceRoot: mkdtempSync(join(tmpdir(), "eva-shell-")), timeoutMs: 10_000 };

describe("shell.exec through a real PTY", () => {
  test("the child sees a terminal on stdout", async () => {
    const result = await runShell(["bash", "-c", "test -t 1 && echo TTY || echo NOTTY"], ctx);
    expect(result.output).toContain("TTY");
    expect(result.output).not.toContain("NOTTY");
    expect(result.code).toBe(0);
  });

  test("the child sees a terminal on stdin as well", async () => {
    const result = await runShell(["bash", "-c", "[ -t 0 ] && echo STDIN-TTY || echo STDIN-PIPE"], ctx);
    expect(result.output).toContain("STDIN-TTY");
  });

  test("isatty is true for the child, which is the whole reason for Bun.Terminal", async () => {
    const result = await runShell(["bash", "-c", "tty"], ctx);
    expect(result.output).toContain("/dev/pts/");
  });

  test("a non-zero exit is a result, not a crash", async () => {
    const result = await runShell(["bash", "-c", "echo before; exit 3"], ctx);
    expect(result.code).toBe(3);
    expect(result.output).toContain("before");
  });

  test("a timeout kills the child and reports 124", async () => {
    const result = await runShell(["sleep", "5"], { ...ctx, timeoutMs: 300 });
    expect(result.timedOut).toBe(true);
    expect(result.code).toBe(124);
    expect(result.durationMs).toBeLessThan(4000);
  });

  test("the workspace is the working directory", async () => {
    const result = await runShell(["pwd"], ctx);
    expect(result.output.trim()).toBe(ctx.workspaceRoot);
  });

  test("no node-pty anywhere: the PTY comes from the runtime", async () => {
    const root = new URL("../../../", import.meta.url).pathname;
    const pkg = (await Bun.file(join(root, "package.json")).json()) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const names = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
    expect(names).not.toContain("node-pty");
    expect(names).not.toContain("ts-node");
    expect(typeof Bun.Terminal).toBe("function");
  });
});
