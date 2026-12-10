import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  countFacts,
  forgetFact,
  forgetMatching,
  getFact,
  listFacts,
  openDatabase,
  recentFacts,
  rememberFact,
  renderKnowledge,
  searchFacts,
  updateFact,
} from "../src/index";

const knowledgeDir = () => mkdtempSync(join(tmpdir(), "eva-knowledge-"));

describe("what eva knows about him", () => {
  test("the same preference said twice is one fact, not two", () => {
    const db = openDatabase(":memory:");
    const first = rememberFact(db, { kind: "preference", text: "Prefers short answers with no filler." });
    const again = rememberFact(db, { kind: "preference", text: "  prefers   SHORT answers with no filler. " });
    expect(first.created).toBe(true);
    expect(again.created).toBe(false);
    expect(again.id).toBe(first.id);
    expect(countFacts(db)).toBe(1);
  });

  test("the same words about something else are a different fact", () => {
    const db = openDatabase(":memory:");
    rememberFact(db, { kind: "preference", text: "Likes TypeScript." });
    rememberFact(db, { kind: "about", text: "Likes TypeScript." });
    expect(countFacts(db)).toBe(2);
  });

  test("retrieval finds a fact from the words of a question, not only its own words", () => {
    const db = openDatabase(":memory:");
    rememberFact(db, { kind: "preference", text: "Prefers short answers with no filler." });
    rememberFact(db, { kind: "project", text: "Building eva, a personal agent on the Vercel AI SDK." });
    const hits = searchFacts(db, "how long should the answers be");
    expect(hits[0]?.text).toContain("short answers");
    expect(searchFacts(db, "eva agent").map((fact) => fact.kind)).toContain("project");
  });

  test("a query with nothing to match finds nothing rather than everything", () => {
    const db = openDatabase(":memory:");
    rememberFact(db, { kind: "about", text: "Lives in Casablanca." });
    expect(searchFacts(db, "!!!")).toEqual([]);
    expect(searchFacts(db, "")).toEqual([]);
  });

  test("a correction keeps the id and replaces the text, and the index follows", () => {
    const db = openDatabase(":memory:");
    const { id } = rememberFact(db, { kind: "preference", text: "Prefers long detailed answers." });
    const updated = updateFact(db, id, "Prefers short answers with no filler.");
    expect(updated?.id).toBe(id);
    expect(getFact(db, id)?.text).toBe("Prefers short answers with no filler.");
    expect(getFact(db, id)?.updated_at).not.toBeNull();
    expect(searchFacts(db, "detailed")).toHaveLength(0);
    expect(searchFacts(db, "filler")).toHaveLength(1);
  });

  test("forgetting by phrase removes the matching facts and leaves the rest", () => {
    const db = openDatabase(":memory:");
    const keep = rememberFact(db, { kind: "about", text: "Lives in Casablanca." });
    rememberFact(db, { kind: "preference", text: "Hates being asked for screenshots." });
    expect(forgetMatching(db, "screenshots")).toBe(1);
    expect(countFacts(db)).toBe(1);
    expect(getFact(db, keep.id)).not.toBeNull();
    expect(forgetFact(db, keep.id)).toBe(true);
    expect(forgetFact(db, keep.id)).toBe(false);
  });

  test("the markdown copy is rendered from the rows, not written twice", () => {
    const db = openDatabase(":memory:");
    rememberFact(db, { kind: "about", text: "Lives in Casablanca." });
    rememberFact(db, { kind: "preference", text: "Prefers short answers with no filler." });
    rememberFact(db, { kind: "person", text: "Moad builds eva on his laptop." });
    const dir = knowledgeDir();
    const written = renderKnowledge(db, dir);
    expect(written).toHaveLength(3);
    expect(existsSync(join(dir, "about-me.md"))).toBe(true);
    const preferences = readFileSync(join(dir, "preferences.md"), "utf8");
    expect(preferences).toContain("short answers");
    expect(readFileSync(join(dir, "index.md"), "utf8")).toContain("preferences.md");
  });

  test("listing by kind and the newest first", () => {
    const db = openDatabase(":memory:");
    rememberFact(db, { kind: "preference", text: "One." });
    rememberFact(db, { kind: "about", text: "Two." });
    rememberFact(db, { kind: "preference", text: "Three." });
    expect(listFacts(db, { kind: "preference" })).toHaveLength(2);
    expect(recentFacts(db, 1)).toHaveLength(1);
  });
});
