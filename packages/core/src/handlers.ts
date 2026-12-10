/**
 * The executors for the runner-side tools: memory and wakes.
 *
 * They live in core rather than in the tools package because they need the
 * database and the config, and core is where both are already in scope. The
 * policy tier was decided before any of this runs, so nothing here re-checks
 * whether it is allowed: by the time a handler is called, the question has been
 * answered and recorded.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import type { EvaConfig } from "@eva/config";
import {
  cancelWake,
  createWake,
  forgetFact,
  forgetMatching,
  getFact,
  pendingWakes,
  rememberFact,
  renderKnowledge,
  searchFacts,
  updateFact,
  type EvaDatabase,
  type FactKind,
} from "@eva/memory";
import type { ToolHandler } from "./tools-bridge";

const expand = (path: string): string =>
  path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;

/**
 * The markdown copy is regenerated after every change, from the rows. It is for
 * him to read and edit by hand, so a write that skipped it would leave the two
 * out of step the first time someone looked.
 */
function renderIfConfigured(db: EvaDatabase, config: EvaConfig): string[] {
  try {
    return renderKnowledge(db, expand(config.memory.knowledgeDir));
  } catch {
    // A read-only home directory is not a reason to lose the fact: the row is
    // already written, and the rendering is a convenience.
    return [];
  }
}

type RememberInput = { text: string; kind?: string; subject?: string; id?: string };

export function memoryHandlers(options: {
  db: EvaDatabase;
  config: EvaConfig;
  conversationId?: string;
}): Record<string, ToolHandler> {
  const { db, config } = options;

  return {
    "memory.remember": async (raw) => {
      const input = raw as RememberInput;
      const kind = (input.kind ?? "about") as FactKind;
      const text = input.subject ? `${input.subject}: ${input.text.trim()}` : input.text.trim();
      if (input.id) {
        const before = getFact(db, input.id);
        if (!before) throw new Error(`no fact with id ${input.id}, so there was nothing to correct`);
        const after = updateFact(db, input.id, text);
        renderIfConfigured(db, config);
        return { action: "rewritten", id: input.id, was: before.text, now: after?.text ?? text };
      }
      const result = rememberFact(db, { kind, text, source: options.conversationId ?? null });
      renderIfConfigured(db, config);
      return result.created
        ? { action: "kept", id: result.id, kind, text }
        : { action: "already known", id: result.id, kind, text };
    },

    "memory.forget": async (raw) => {
      const input = raw as { id?: string; match?: string };
      if (input.id) {
        const fact = getFact(db, input.id);
        if (!fact) return { removed: 0, note: `no fact with id ${input.id}` };
        const gone = forgetFact(db, input.id);
        renderIfConfigured(db, config);
        return { removed: gone ? 1 : 0, text: fact.text };
      }
      if (!input.match) throw new Error("memory.forget needs an id or a phrase to match");
      const removed = forgetMatching(db, input.match);
      renderIfConfigured(db, config);
      return { removed, match: input.match };
    },

    "memory.search": async (raw) => {
      const input = raw as { query: string; limit?: number };
      const facts = searchFacts(db, input.query, input.limit ?? 10);
      return {
        count: facts.length,
        facts: facts.map((fact) => ({ id: fact.id, kind: fact.kind, text: fact.text })),
      };
    },

    "wake.create": async (raw) => {
      const input = raw as {
        prompt: string;
        at?: string;
        everyMinutes?: number;
        condition?: string;
        conversationId?: string;
      };
      const interval = input.everyMinutes;
      const kind = interval ? (input.condition ? "condition" : "every") : "at";
      if (kind === "at" && !input.at) {
        throw new Error("wake.create needs at, or everyMinutes, so it knows when to fire");
      }
      // Unattended work needs a ceiling, and a wake that keeps re-creating
      // itself is the obvious way to lose it. Both limits are refusals the model
      // reads and can act on, not silent drops.
      const pending = pendingWakes(db);
      if (pending.length >= config.wakes.maxPending) {
        throw new Error(
          `there are already ${pending.length} pending wakes, which is the limit (${config.wakes.maxPending}). ` +
            "Cancel one with wake.cancel before adding another.",
        );
      }
      const duplicate = pending.find(
        (row) => row.prompt.trim().toLowerCase() === input.prompt.trim().toLowerCase(),
      );
      if (duplicate) {
        return {
          id: duplicate.id,
          kind: duplicate.kind,
          dueAt: duplicate.due_at,
          note: "A wake with this exact prompt is already pending, so nothing new was scheduled.",
        };
      }
      const wake = createWake(db, {
        kind,
        prompt: input.prompt,
        ...(input.at ? { dueAt: input.at } : {}),
        ...(interval ? { intervalMinutes: interval } : {}),
        ...(input.condition ? { condition: input.condition } : {}),
        conversationId: input.conversationId ?? options.conversationId ?? null,
      });
      return {
        id: wake.id,
        kind: wake.kind,
        dueAt: wake.due_at,
        intervalMinutes: wake.interval_minutes,
        note: "It fires through the normal path, so anything it asks for still needs approval.",
      };
    },

    "wake.list": async () => ({
      wakes: pendingWakes(db).map((wake) => ({
        id: wake.id,
        kind: wake.kind,
        prompt: wake.prompt,
        dueAt: wake.due_at,
        intervalMinutes: wake.interval_minutes,
      })),
    }),

    "wake.cancel": async (raw) => {
      const input = raw as { id: string };
      return { id: input.id, cancelled: cancelWake(db, input.id) };
    },
  };
}
