/**
 * The readable copy of what eva knows: two markdown files rendered from the
 * facts table, rewritten whole and swapped in with a rename so a crash mid-write
 * cannot leave a half file behind.
 */
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Database } from "bun:sqlite";
import { listFacts, type Fact } from "./facts";

const HEADERS: Record<string, string> = {
  about: "# About him\n\nFacts eva has been told, or worked out and written down. Each line carries the date and where it came from.\n",
  preference: "# How he likes things\n\nStated preferences, newest last. Anything here was said by him, not inferred from a hunch.\n",
};

function line(fact: Fact): string {
  const when = (fact.updated_at ?? fact.created_at).slice(0, 10);
  const source = fact.source ? ` _(from ${fact.source})_` : "";
  return `- ${fact.text} — ${when}${source}`;
}

function writeAtomic(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, content, "utf8");
  renameSync(temporary, path);
}

/** Render every knowledge file. Returns the paths written. */
export function renderKnowledge(db: Database, dir: string): string[] {
  const written: string[] = [];
  const all = listFacts(db, { limit: 1000 });

  for (const kind of ["about", "preference"] as const) {
    const facts = all.filter((fact) => fact.kind === kind).reverse();
    const body = facts.length === 0 ? "_Nothing yet._\n" : `${facts.map(line).join("\n")}\n`;
    const path = join(dir, kind === "about" ? "about-me.md" : "preferences.md");
    writeAtomic(path, `${HEADERS[kind]}\n${body}`);
    written.push(path);
  }

  const counts = ["about", "preference", "person", "project"].map(
    (kind) => `- ${kind}: ${all.filter((fact) => fact.kind === kind).length}`,
  );
  const index = [
    "# What eva knows",
    "",
    "Rendered from the facts table after every change. Edit nothing here: change the fact, and this file follows.",
    "",
    "Files:",
    "- about-me.md: who he is",
    "- preferences.md: how he likes things",
    "",
    ...counts,
    "",
    `Last rendered ${new Date().toISOString()}`,
    "",
  ].join("\n");
  const indexPath = join(dir, "index.md");
  writeAtomic(indexPath, index);
  written.push(indexPath);

  return written;
}
