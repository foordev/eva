import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repoRoot = new URL("../../../", import.meta.url).pathname;

/** A throwaway config, so the test never touches the real workspace or database. */
function scratchConfig(): { configPath: string; workspace: string } {
  const dir = mkdtempSync(join(tmpdir(), "eva-cli-"));
  const workspace = join(dir, "workspace");
  const configPath = join(dir, "eva.config.ts");
  writeFileSync(
    configPath,
    `export default {
  workspaceRoot: ${JSON.stringify(workspace)},
  database: ${JSON.stringify(join(dir, "eva.db"))},
  roles: { chat: { model: "stub/echo", fallback: [] } },
};
`,
  );
  return { configPath, workspace };
}

async function run(args: string[], stdin?: string) {
  const proc = Bun.spawn(["bun", "run", "apps/runner/src/index.ts", ...args], {
    cwd: repoRoot,
    env: process.env,
    stdin: stdin ? new TextEncoder().encode(stdin) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, code };
}

describe("the CLI", () => {
  test("eva tools prints the registry with its tiers", async () => {
    const { configPath } = scratchConfig();
    const result = await run(["tools", "--config", configPath]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("fs.write");
    expect(result.stdout).toContain("medium");
    expect(result.stdout).toContain("shell.exec");
    expect(result.stdout).toContain("system.info  low");
    // The sample input for shell.exec is an allowlisted command, so medium.
    expect(result.stdout).toContain("Runs git, which is on the allowlist.");
  });

  test("eva status reports the config it actually loaded", async () => {
    const { configPath, workspace } = scratchConfig();
    const result = await run(["status", "--config", configPath]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(workspace);
    expect(result.stdout).toContain("stub/echo");
    expect(result.stdout).toContain("bun");
  });

  test("eva chat answers a prompt with the stub provider", async () => {
    const { configPath } = scratchConfig();
    const result = await run(["chat", "hello from the test", "--config", configPath]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("stub model");
    expect(result.stdout).toContain("hello from the test");
    expect(result.stdout).toContain("[model stub/echo");
  });

  test("eva chat runs a tool and says so in the footer", async () => {
    const { configPath } = scratchConfig();
    const result = await run(["chat", "list files", "--config", configPath]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("[fs.list ok fs.list.workspace]");
  });

  test("eva runs reads the audit trail back out of SQLite", async () => {
    const { configPath } = scratchConfig();
    await run(["chat", "hello", "--config", configPath]);
    const result = await run(["runs", "--json", "--config", configPath]);
    expect(result.code).toBe(0);
    const rows = JSON.parse(result.stdout) as Array<{ status: string; model: string }>;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]?.status).toBe("ok");
    expect(rows[0]?.model).toBe("stub/echo");
  });

  test("an unknown command exits non-zero with a hint", async () => {
    const { configPath } = scratchConfig();
    const result = await run(["nonsense", "--config", configPath]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("unknown command");
  });
});
