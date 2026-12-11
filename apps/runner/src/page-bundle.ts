/**
 * Make sure the page's bundles are there and belong to the sources on disk.
 *
 * The build output is not tracked: it is a build, and a repo that carries one
 * goes stale the first time someone edits a source and forgets. So the runner
 * checks before it serves, rebuilds when the bundle is missing or older than the
 * page sources, and if the rebuild does not work it refuses with one line rather
 * than serving a page that half-works.
 */
import { bundleState } from "../../ui/bundle";

export type BundleReady = { version: string; built: boolean };

export function ensureBundle(uiDir: string): BundleReady {
  const before = bundleState(uiDir);
  if (before.ok) return { version: before.version, built: false };

  const why = before.reason.split(":")[0] ?? "the page's scripts need a build";
  console.log(`eva page: ${why}; building them now`);
  const build = Bun.spawnSync(["bun", "run", "build"], {
    cwd: uiDir,
    stdout: "pipe",
    stderr: "pipe",
  });

  const after = bundleState(uiDir);
  if (after.ok) {
    console.log(`eva page: built apps/ui/dist at ${after.version.slice(0, 12)}`);
    return { version: after.version, built: true };
  }
  const detail = (build.stderr?.toString() ?? "").trim().split("\n").filter(Boolean).slice(-2).join(" ");
  throw new Error(`${after.reason}${detail ? ` The build said: ${detail}` : ""}`);
}
