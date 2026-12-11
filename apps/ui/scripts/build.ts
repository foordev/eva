/**
 * Build the page's bundles and record the version they belong to.
 *
 * The order matters and is the whole point of this script: the version is
 * computed from the sources first, then baked into the bundle, then written next
 * to it. Building and stamping in separate steps is what let a commit claim to
 * ship a bundle it did not ship.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sourceHashes, versionOf, type BundleStamp } from "../bundle";

const root = new URL("..", import.meta.url).pathname;
const sources = sourceHashes(root);
const version = versionOf(sources);

const run = (argv: string[]): void => {
  const child = Bun.spawnSync(argv, { cwd: root, stdout: "inherit", stderr: "inherit" });
  if (child.exitCode !== 0) process.exit(child.exitCode ?? 1);
};

mkdirSync(join(root, "dist"), { recursive: true });
run([
  "bun",
  "build",
  "src/islands.tsx",
  "--outfile",
  "dist/page.js",
  "--target",
  "browser",
  "--format=iife",
  "--minify",
  "--define",
  `__EVA_BUNDLE_VERSION__=${JSON.stringify(version)}`,
]);
run(["bun", "x", "@tailwindcss/cli", "-i", "src/thread.css", "-o", "dist/thread.css", "--minify"]);

const stamp: BundleStamp = { version, builtAt: new Date().toISOString(), sources };
writeFileSync(join(root, "dist", "build.json"), `${JSON.stringify(stamp, null, 2)}\n`);
console.log(`built apps/ui/dist at ${version.slice(0, 12)}`);
