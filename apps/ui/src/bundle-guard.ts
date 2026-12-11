/**
 * The bundle's own copy of the version it was built for.
 *
 * The page carries the version it expects. If the two differ, the scripts were
 * built for a different page, and running them produces the worst kind of page:
 * one that loads, half-works, and blames something else. So they do not run, and
 * the page says which command fixes it.
 *
 * The DOM is reached through `globalThis` rather than the DOM lib, because the
 * rest of this repo is typed without it and pulling the lib in for one file
 * changes types in the runner.
 */
declare const __EVA_BUNDLE_VERSION__: string;

type PageDocument = {
  querySelector(selector: string): { getAttribute(name: string): string | null } | null;
  body: { dataset: Record<string, string | undefined> };
};

const doc = (globalThis as unknown as { document: PageDocument }).document;
const win = globalThis as unknown as { evaBundleVersion?: string };

export const BUNDLE_VERSION: string =
  typeof __EVA_BUNDLE_VERSION__ === "string" ? __EVA_BUNDLE_VERSION__ : "unversioned";

let decided: boolean | null = null;

/** True when this bundle must not mount: the page belongs to another build. */
export function refuseIsland(): boolean {
  if (decided !== null) return decided;
  const expected = doc.querySelector('meta[name="eva-bundle"]')?.getAttribute("content") ?? null;
  win.evaBundleVersion = BUNDLE_VERSION;
  decided = expected !== BUNDLE_VERSION;
  if (decided) doc.body.dataset.islands = "mismatch";
  return decided;
}

// Set even when no island mounts, so the page can compare without guessing.
refuseIsland();
