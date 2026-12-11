import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema } from "@eva/config";
import { TOOL_DEFINITIONS } from "@eva/tools";
import { openDatabase } from "@eva/memory";
import type { PolicyContext } from "@eva/tools";
import { readInventory, renderInventory } from "../src/inventory";
import { startPage } from "../src/page";

const policy: PolicyContext = {
  channel: "cli",
  workspaceRoot: "/tmp/eva-inventory-ws",
  mediumAtKeyboard: "auto",
  shellAllowlist: ["ls"],
};

const base = ConfigSchema.parse({
  roles: { chat: { model: "stub/echo" } },
  workspaceRoot: "/tmp/eva-inventory-ws",
  providers: {
    "two-keys": { kind: "openai-compatible", baseURL: "https://api.example.test/v1", models: ["a", "b"], keys: ["INV_KEY_A", "INV_KEY_B"] },
  },
});
const voice = { stt: false, tts: false };
const read = (config = base) =>
  readInventory({ config, policy, voice, dashboardUrl: "http://127.0.0.1:7788", pageUrl: "http://127.0.0.1:7789/#t" });

describe("the inventory", () => {
  test("every tool in the registry is listed, priced by the policy engine", () => {
    const data = read();
    expect(data.tools.error).toBeUndefined();
    expect(data.tools.rows.map((row) => row.name).sort()).toEqual(TOOL_DEFINITIONS.map((t) => t.name).sort());
    // The destructive ones are their own group, and shell.exec is one of them.
    const group = data.tools.groups.find((entry) => entry.tier === "high");
    expect(group?.rows.map((row) => row.name)).toContain("shell.exec");
    expect(data.tools.rows.find((row) => row.name === "fs.read")?.inside).toBe("low");
    expect(data.tools.rows.find((row) => row.name === "fs.read")?.outside).toBe("high");
  });

  test("keys are counted, never printed", () => {
    process.env.INV_KEY_A = "sk-secret-value-that-must-not-appear";
    const data = read();
    const html = renderInventory(data, { config: base, policy, voice, dashboardUrl: "http://127.0.0.1:7788", pageUrl: "x" });
    expect(data.providers.rows[0]?.key).toBe("1 of 2 set");
    expect(html).not.toContain("sk-secret-value-that-must-not-appear");
    expect(html).not.toContain("INV_KEY_A");
    delete process.env.INV_KEY_A;
  });

  test("plugins say they are not built instead of drawing an empty grid", () => {
    const html = renderInventory(read(), { config: base, policy, voice, dashboardUrl: "http://127.0.0.1:7788", pageUrl: "x" });
    expect(html).toContain("no plugin loader");
    expect(html).toContain("no MCP client");
  });

  test("a section that cannot read its truth says so", () => {
    const broken = ConfigSchema.parse({ ...base, providers: undefined });
    const data = read(broken);
    const html = renderInventory(data, { config: broken, policy, voice, dashboardUrl: "x", pageUrl: "x" });
    expect(html).toContain("No provider is configured");
  });

  test("the route needs the session token, and serves the real registry", async () => {
    const page = startPage({ config: base, db: openDatabase(":memory:"), policy, port: 0 });
    try {
      const refused = await fetch(`http://127.0.0.1:${page.port}/inventory`);
      expect(refused.status).toBe(403);
      const served = await fetch(`http://127.0.0.1:${page.port}/inventory?t=${page.token}`);
      expect(served.status).toBe(200);
      const html = await served.text();
      for (const definition of TOOL_DEFINITIONS) expect(html).toContain(definition.name);
      expect(html).toContain("no plugin loader");
    } finally {
      page.stop();
    }
  });
});
