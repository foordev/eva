/**
 * The version the page and its scripts have to agree on.
 *
 * The page ships its built bundles in the repo, so a pull can leave the HTML and
 * the scripts from two different builds. A stale bundle is worse than a missing
 * one: the page half-works and every symptom lies about its cause, which is how
 * "the transcript is empty" reads as a broken conversation instead of an unbuilt
 * script.
 *
 * So the version is a hash of the page sources. It is baked into the bundle at
 * build time, recorded in `dist/build.json`, and written into the served page.
 * The runner refuses to serve a page whose two halves disagree, and the page
 * refuses to run a bundle that was built for a different page.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export type BundleStamp = {
  version: string;
  builtAt?: string;
  sources: Record<string, string>;
};

const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
};

/**
 * The files the page is made of: the React sources and the hand-written page
 * itself. Both, because a version that covered only `src/` would let `app.js`
 * change without the bundle being rebuilt, which is the same stale page in a
 * different coat.
 */
const PAGE_FILES = [
  "page.html",
  "app.js",
  "style.css",
  "face.js",
  "face.css",
  "preview.html",
  "preview.js",
  "preview.css",
];

/** A hash per page file, keyed by its path under apps/ui. */
export function sourceHashes(uiRoot: string): Record<string, string> {
  const files: string[] = [];
  const src = join(uiRoot, "src");
  if (existsSync(src)) files.push(...walk(src));
  for (const name of PAGE_FILES) {
    const full = join(uiRoot, name);
    if (existsSync(full)) files.push(full);
  }
  const hashes: Record<string, string> = {};
  for (const file of files.sort()) {
    hashes[relative(uiRoot, file)] = createHash("sha256").update(readFileSync(file)).digest("hex");
  }
  return hashes;
}

/** One version for the whole page, from the sources it was built out of. */
export function versionOf(sources: Record<string, string>): string {
  const hash = createHash("sha256");
  for (const path of Object.keys(sources).sort()) hash.update(`${path}:${sources[path]}\n`);
  return hash.digest("hex");
}

export function readStamp(uiRoot: string): BundleStamp | null {
  const path = join(uiRoot, "dist", "build.json");
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as BundleStamp;
    return typeof parsed.version === "string" ? parsed : null;
  } catch {
    return null;
  }
}

export type BundleState = { ok: true; version: string } | { ok: false; reason: string };

/**
 * Whether the page on disk can be served. The command in every reason is the one
 * that fixes it, because a refusal that does not say what to run is just a wall.
 */
export function bundleState(uiRoot: string): BundleState {
  const stamp = readStamp(uiRoot);
  const bundles = ["page.js", "thread.css"];
  const missing = bundles.filter((name) => !existsSync(join(uiRoot, "dist", name)));
  if (!stamp) {
    return {
      ok: false,
      reason: "the page's scripts are not built: run `bun run build:ui`, then start again",
    };
  }
  if (missing.length > 0) {
    return {
      ok: false,
      reason: `the page is missing ${missing.join(" and ")}: run \`bun run build:ui\`, then start again`,
    };
  }
  const current = versionOf(sourceHashes(uiRoot));
  if (current !== stamp.version) {
    return {
      ok: false,
      reason:
        "the page's bundles are stale: apps/ui/src changed after they were built. " +
        "run `bun run build:ui`, then start again",
    };
  }
  return { ok: true, version: stamp.version };
}
