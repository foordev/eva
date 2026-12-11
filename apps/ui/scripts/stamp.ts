/**
 * Write the fingerprint the drift test compares against.
 *
 * The page ships its built bundles in the repo, because it has no build step at
 * run time: a fresh clone has to serve a working page. That trade only holds if
 * the bundles cannot quietly fall behind their sources, so the build records a
 * hash of every source file it was made from and `test/dist.test.ts` recomputes
 * it. A stale bundle fails the suite instead of shipping.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("..", import.meta.url).pathname;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

export function sourceHashes(): Record<string, string> {
  const files = walk(join(root, "src")).sort();
  const hashes: Record<string, string> = {};
  for (const file of files) {
    hashes[relative(root, file)] = createHash("sha256").update(readFileSync(file)).digest("hex");
  }
  return hashes;
}

if (import.meta.main) {
  const out = join(root, "dist", "build.json");
  writeFileSync(out, `${JSON.stringify({ sources: sourceHashes() }, null, 2)}\n`);
  console.log(`stamped ${out}`);
}
