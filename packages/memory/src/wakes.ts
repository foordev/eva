/**
 * The clock: work eva scheduled for itself, in the same database as everything
 * else, so a wake survives a restart and a fired wake is a row.
 *
 * Three kinds, one table. `at` fires once at a time, `every` fires on a cadence,
 * and `condition` is a cadence wake whose prompt is a question the runner asks
 * each time it fires.
 */
import type { Database } from "bun:sqlite";
import { id, now } from "./ids";

export const WAKE_KINDS = ["at", "every", "condition"] as const;
export type WakeKind = (typeof WAKE_KINDS)[number];

export type WakeStatus = "pending" | "firing" | "fired" | "canceled" | "failed";

export type Wake = {
  id: string;
  kind: WakeKind;
  prompt: string;
  due_at: string | null;
  interval_minutes: number | null;
  condition: string | null;
  conversation_id: string | null;
  channel: string;
  status: WakeStatus;
  created_at: string;
  next_due_at: string | null;
  fired_at: string | null;
  run_id: string | null;
  late_by_seconds: number | null;
  note: string | null;
};

export type NewWake = {
  kind: WakeKind;
  prompt: string;
  /** For `at`: when it should fire. */
  dueAt?: string;
  /** For `every` and `condition`: the cadence, in minutes. */
  intervalMinutes?: number;
  /** For `condition`: what to check, phrased as a question. */
  condition?: string;
  conversationId?: string | null;
  channel?: string;
};

export function createWake(db: Database, wake: NewWake): Wake {
  const prompt = wake.prompt.trim();
  if (!prompt) throw new Error("a wake needs a prompt: that is what eva is asked when it fires");
  if (wake.kind === "at" && !wake.dueAt) throw new Error("a wake of kind at needs dueAt");
  if (wake.kind !== "at" && !wake.intervalMinutes) {
    throw new Error(`a wake of kind ${wake.kind} needs intervalMinutes`);
  }
  if (wake.kind === "condition" && !wake.condition) {
    throw new Error("a condition wake needs the condition to check");
  }
  const wakeId = id("wake");
  // A cadence wake may be anchored at a chosen time ("every hour, starting at
  // 9"); without one it starts one interval from now. The anchor is what makes
  // the repeat land on the hour rather than an hour after whenever it was made.
  const firstDue = wake.dueAt
    ? new Date(wake.dueAt).toISOString()
    : new Date(Date.now() + (wake.intervalMinutes as number) * 60_000).toISOString();
  db.query(
    `INSERT INTO wakes (id, kind, prompt, due_at, interval_minutes, condition, conversation_id, channel, status, created_at, next_due_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
  ).run(
    wakeId,
    wake.kind,
    prompt,
    wake.dueAt ? new Date(wake.dueAt).toISOString() : null,
    wake.intervalMinutes ?? null,
    wake.condition ?? null,
    wake.conversationId ?? null,
    wake.channel ?? "cli",
    now(),
    firstDue,
  );
  return getWake(db, wakeId) as Wake;
}

export function getWake(db: Database, wakeId: string): Wake | null {
  return (db.query("SELECT * FROM wakes WHERE id = ?").get(wakeId) as Wake | null) ?? null;
}

export function listWakes(db: Database, status?: WakeStatus): Wake[] {
  if (status) {
    return db.query("SELECT * FROM wakes WHERE status = ? ORDER BY next_due_at").all(status) as Wake[];
  }
  return db.query("SELECT * FROM wakes ORDER BY created_at DESC LIMIT 50").all() as Wake[];
}

export function pendingWakes(db: Database): Wake[] {
  return db
    .query("SELECT * FROM wakes WHERE status = 'pending' ORDER BY next_due_at")
    .all() as Wake[];
}

/** Wakes whose time has come, oldest first. */
export function dueWakes(db: Database, at: string = now()): Wake[] {
  return db
    .query("SELECT * FROM wakes WHERE status = 'pending' AND next_due_at IS NOT NULL AND next_due_at <= ? ORDER BY next_due_at")
    .all(at) as Wake[];
}

/**
 * Take a wake for firing. One atomic update, so two ticks (or two processes)
 * cannot both fire it: exactly one of them sees `changes === 1`.
 */
export function claimWake(db: Database, wakeId: string): boolean {
  const result = db
    .query("UPDATE wakes SET status = 'firing' WHERE id = ? AND status = 'pending'")
    .run(wakeId);
  return result.changes === 1;
}

export function completeWake(
  db: Database,
  wakeId: string,
  result: { runId?: string | null; lateBySeconds?: number | null },
): void {
  db.query(
    "UPDATE wakes SET status = 'fired', fired_at = ?, run_id = ?, late_by_seconds = ?, next_due_at = NULL WHERE id = ?",
  ).run(now(), result.runId ?? null, result.lateBySeconds ?? null, wakeId);
}

/** A cadence wake goes back to pending, due at its next slot after `after`. */
export function rescheduleWake(db: Database, wakeId: string, nextDueAt: string): void {
  db.query("UPDATE wakes SET status = 'pending', next_due_at = ?, fired_at = ? WHERE id = ?").run(
    nextDueAt,
    now(),
    wakeId,
  );
}

export function failWake(db: Database, wakeId: string, error: string): void {
  db.query("UPDATE wakes SET status = 'failed', note = ?, fired_at = ? WHERE id = ?").run(
    error.slice(0, 500),
    now(),
    wakeId,
  );
}

export function cancelWake(db: Database, wakeId: string): boolean {
  const result = db
    .query("UPDATE wakes SET status = 'canceled', note = ? WHERE id = ? AND status IN ('pending', 'firing')")
    .run(`canceled ${now()}`, wakeId);
  return result.changes === 1;
}

/**
 * The next slot for a cadence wake, counted from its own schedule rather than
 * from now, so a laptop that slept through three slots does not fire three times
 * or drift an hour a day.
 */
export function nextSlot(wake: Wake, after: Date = new Date()): string {
  const intervalMs = (wake.interval_minutes ?? 60) * 60_000;
  const anchor = wake.next_due_at ? new Date(wake.next_due_at).getTime() : after.getTime();
  let next = anchor + intervalMs;
  while (next <= after.getTime()) next += intervalMs;
  return new Date(next).toISOString();
}

/** How late a wake is, in whole seconds. */
export function latenessSeconds(wake: Wake, at: Date = new Date()): number {
  if (!wake.next_due_at) return 0;
  const due = new Date(wake.next_due_at).getTime();
  return Math.max(0, Math.round((at.getTime() - due) / 1000));
}

/**
 * Repair what a hard stop left behind. A wake that was mid-fire when the
 * process died is not fired again: a duplicate reminder is worse than one the
 * record shows went wrong. A cadence wake goes back on its own schedule, so a
 * crash does not end the repeat.
 */
export function recoverInterruptedWakes(db: Database): number {
  const stuck = db.query("SELECT * FROM wakes WHERE status = 'firing'").all() as Wake[];
  for (const wake of stuck) {
    if (wake.kind === "at") {
      failWake(db, wake.id, "the process stopped while this wake was firing; it was not fired again");
    } else {
      rescheduleWake(db, wake.id, nextSlot(wake, new Date()));
    }
  }
  return stuck.length;
}
