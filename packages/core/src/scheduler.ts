/**
 * The runner side of the clock. One tick: find what is due, take it, run it, and
 * put the row in the state that says what happened.
 *
 * Three properties matter and each one is a line here rather than a promise:
 * a wake fires once (claimWake is a single atomic update), a wake that came due
 * while the laptop slept is delivered late and says so (latenessSeconds), and a
 * cadence wake counts from its own schedule so a long nap does not produce a
 * burst of catch-up fires.
 */
import type { EvaConfig } from "@eva/config";
import {
  claimWake,
  completeWake,
  dueWakes,
  failWake,
  latenessSeconds,
  nextSlot,
  rescheduleWake,
  type EvaDatabase,
  type Wake,
} from "@eva/memory";

export type WakeOutcome = {
  wake: Wake;
  lateBySeconds: number;
  runId?: string;
  error?: string;
};

export type WakeRunner = (wake: Wake, info: { lateBySeconds: number }) => Promise<{ runId?: string }>;

export async function fireDueWakes(
  db: EvaDatabase,
  run: WakeRunner,
  options: { now?: Date; limit?: number } = {},
): Promise<WakeOutcome[]> {
  const at = options.now ?? new Date();
  const outcomes: WakeOutcome[] = [];
  for (const wake of dueWakes(db, at.toISOString()).slice(0, options.limit ?? 5)) {
    if (!claimWake(db, wake.id)) continue; // someone else took it, or it is not pending
    const lateBySeconds = latenessSeconds(wake, at);
    try {
      const result = await run(wake, { lateBySeconds });
      if (wake.kind === "at") {
        completeWake(db, wake.id, { runId: result.runId, lateBySeconds });
      } else {
        rescheduleWake(db, wake.id, nextSlot(wake, at));
      }
      outcomes.push({ wake, lateBySeconds, ...(result.runId ? { runId: result.runId } : {}) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failWake(db, wake.id, message);
      outcomes.push({ wake, lateBySeconds, error: message });
    }
  }
  return outcomes;
}

/**
 * What eva is asked when a wake fires. A late wake says it is late and by how
 * much, in the prompt itself, because a reminder that arrives an hour late and
 * pretends it is on time is worse than no reminder.
 */
export function wakePrompt(wake: Wake, lateBySeconds: number, config: EvaConfig): string {
  const lines = [wake.prompt];
  if (wake.kind === "condition" && wake.condition) {
    lines.push(`The condition to check: ${wake.condition}`);
    lines.push("If it is not true, answer with one short line saying so and nothing else.");
  }
  if (lateBySeconds > config.wakes.lateGraceSeconds) {
    const minutes = Math.round(lateBySeconds / 60);
    lines.push(
      `This wake was due ${minutes} minute${minutes === 1 ? "" : "s"} ago and the machine was not running it then, so say that it is late before anything else.`,
    );
  }
  return lines.join("\n\n");
}
