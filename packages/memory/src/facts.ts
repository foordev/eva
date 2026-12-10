/**
 * What eva knows about him, as rows with a full-text index.
 *
 * The database is the record; the markdown under the knowledge directory is a
 * rendering of it. Two stores would drift, so there is one, and the files are
 * regenerated from it every time a fact changes.
 */
import type { Database } from "bun:sqlite";
import { id, now } from "./ids";

export const FACT_KINDS = ["about", "preference", "person", "project", "decision"] as const;
export type FactKind = (typeof FACT_KINDS)[number];

export type Fact = {
  id: string;
  kind: FactKind;
  text: string;
  source: string | null;
  created_at: string;
  updated_at: string | null;
};

const normalise = (text: string): string => text.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Write a fact, or touch the one that already says the same thing. A preference
 * restated in the same words is the same preference, not a second one, and a
 * memory full of near-duplicates retrieves worse than one that is deduplicated.
 */
export function rememberFact(
  db: Database,
  fact: { kind: FactKind; text: string; source?: string | null },
): { id: string; created: boolean } {
  const text = fact.text.trim();
  if (text.length === 0) throw new Error("a fact needs text");
  const existing = db
    .query("SELECT id FROM facts WHERE kind = ? AND lower(trim(text)) = ?")
    .get(fact.kind, normalise(text)) as { id: string } | null;
  if (existing) {
    db.query("UPDATE facts SET updated_at = ? WHERE id = ?").run(now(), existing.id);
    return { id: existing.id, created: false };
  }
  const factId = id("fact");
  db.query("INSERT INTO facts (id, kind, text, source, created_at) VALUES (?, ?, ?, ?, ?)").run(
    factId,
    fact.kind,
    text,
    fact.source ?? null,
    now(),
  );
  return { id: factId, created: true };
}

export function getFact(db: Database, factId: string): Fact | null {
  return (db.query("SELECT * FROM facts WHERE id = ?").get(factId) as Fact | null) ?? null;
}

/**
 * Replace what a fact says, keeping its id and its created_at. A correction is
 * a rewrite of the same belief, not a new belief, so the row that people read
 * stays the row they knew about.
 */
export function updateFact(db: Database, factId: string, text: string): Fact | null {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("a fact needs text");
  const changed = db
    .query("UPDATE facts SET text = ?, updated_at = ? WHERE id = ?")
    .run(trimmed, now(), factId).changes;
  return changed > 0 ? getFact(db, factId) : null;
}

export function forgetFact(db: Database, factId: string): boolean {
  return db.query("DELETE FROM facts WHERE id = ?").run(factId).changes > 0;
}

/** "Forget that": delete every fact whose text matches, and say how many went. */
export function forgetMatching(db: Database, query: string): number {
  const trimmed = query.trim();
  if (!trimmed) return 0;
  const exact = db.query("DELETE FROM facts WHERE id = ?").run(trimmed);
  if (exact.changes > 0) return exact.changes;
  const matches = searchFacts(db, trimmed, 50);
  let removed = 0;
  for (const fact of matches) if (forgetFact(db, fact.id)) removed += 1;
  if (removed === 0) {
    const like = db
      .query("DELETE FROM facts WHERE lower(text) LIKE ?")
      .run(`%${trimmed.toLowerCase()}%`);
    removed = like.changes;
  }
  return removed;
}

/** Full-text retrieval, best match first. An empty or punctuation-only query finds nothing. */
export function searchFacts(db: Database, query: string, limit = 8): Fact[] {
  // Any of the words, not all of them: "how long should answers be" has to find
  // "prefers short answers", and an implicit AND would find nothing at all.
  const words = query
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 2)
    .slice(0, 12);
  if (words.length === 0) return [];
  const cleaned = words.map((word) => `${word}*`).join(" OR ");
  try {
    return db
      .query(
        `SELECT f.id, f.kind, f.text, f.source, f.created_at, f.updated_at
         FROM facts f JOIN facts_fts ON facts_fts.rowid = f.rowid
         WHERE facts_fts MATCH ? ORDER BY rank LIMIT ?`,
      )
      .all(cleaned, limit) as Fact[];
  } catch {
    // A query FTS5 cannot parse is a miss, not a crash.
    return [];
  }
}

export function listFacts(db: Database, options: { limit?: number; kind?: FactKind } = {}): Fact[] {
  const limit = options.limit ?? 100;
  if (options.kind) {
    return db
      .query("SELECT * FROM facts WHERE kind = ? ORDER BY created_at DESC LIMIT ?")
      .all(options.kind, limit) as Fact[];
  }
  return db.query("SELECT * FROM facts ORDER BY created_at DESC LIMIT ?").all(limit) as Fact[];
}

export function countFacts(db: Database): number {
  return (db.query("SELECT count(*) AS n FROM facts").get() as { n: number }).n;
}

/** The most recent facts, for the prompt when a query finds little. */
export function recentFacts(db: Database, limit = 5): Fact[] {
  return db.query("SELECT * FROM facts ORDER BY created_at DESC LIMIT ?").all(limit) as Fact[];
}
