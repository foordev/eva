import { describe, expect, test } from "bun:test";
import {
  claimWake,
  completeWake,
  createWake,
  dueWakes,
  getWake,
  latenessSeconds,
  listWakes,
  nextSlot,
  openDatabase,
  pendingWakes,
  recoverInterruptedWakes,
  rescheduleWake,
  cancelWake,
} from "../src/index";

const at = (iso: string) => new Date(iso);

describe("the clock", () => {
  test("a wake is pending until its time, then due", () => {
    const db = openDatabase(":memory:");
    const wake = createWake(db, {
      kind: "at",
      prompt: "check the build",
      dueAt: "2026-12-11T09:00:00.000Z",
    });
    expect(pendingWakes(db)).toHaveLength(1);
    expect(dueWakes(db, "2026-12-11T08:59:59.000Z")).toHaveLength(0);
    expect(dueWakes(db, "2026-12-11T09:00:00.000Z").map((row) => row.id)).toEqual([wake.id]);
  });

  test("a wake is taken exactly once, even if two ticks see it", () => {
    const db = openDatabase(":memory:");
    const wake = createWake(db, { kind: "at", prompt: "check", dueAt: "2026-12-11T09:00:00.000Z" });
    expect(claimWake(db, wake.id)).toBe(true);
    expect(claimWake(db, wake.id)).toBe(false);
    expect(dueWakes(db, "2026-12-11T10:00:00.000Z")).toHaveLength(0);
  });

  test("a cadence wake counts from its own schedule, so a nap does not cause a burst", () => {
    const db = openDatabase(":memory:");
    const wake = createWake(db, {
      kind: "every",
      prompt: "check the build",
      intervalMinutes: 60,
      dueAt: "2026-12-11T09:00:00.000Z",
    });
    // Fired three hours late: the next slot is the next hour boundary, not now + 1h.
    expect(nextSlot(wake, at("2026-12-11T12:30:00.000Z"))).toBe("2026-12-11T13:00:00.000Z");
    // On time: the next slot is exactly one interval later.
    expect(nextSlot(wake, at("2026-12-11T09:00:05.000Z"))).toBe("2026-12-11T10:00:00.000Z");
  });

  test("lateness is measured, so a wake can say it is late", () => {
    const db = openDatabase(":memory:");
    const wake = createWake(db, { kind: "at", prompt: "check", dueAt: "2026-12-11T09:00:00.000Z" });
    expect(latenessSeconds(wake, at("2026-12-11T09:00:30.000Z"))).toBe(30);
    expect(latenessSeconds(wake, at("2026-12-11T09:12:00.000Z"))).toBe(720);
    expect(latenessSeconds(wake, at("2026-12-11T08:00:00.000Z"))).toBe(0);
  });

  test("completing, rescheduling and cancelling each leave one clear state", () => {
    const db = openDatabase(":memory:");
    const one = createWake(db, { kind: "at", prompt: "one", dueAt: "2026-12-11T09:00:00.000Z" });
    claimWake(db, one.id);
    completeWake(db, one.id, { runId: "run_1", lateBySeconds: 4 });
    const fired = getWake(db, one.id);
    expect(fired?.status).toBe("fired");
    expect(fired?.run_id).toBe("run_1");
    expect(fired?.late_by_seconds).toBe(4);

    const every = createWake(db, { kind: "every", prompt: "two", intervalMinutes: 30, dueAt: "2026-12-11T09:00:00.000Z" });
    claimWake(db, every.id);
    rescheduleWake(db, every.id, "2026-12-11T09:30:00.000Z");
    expect(getWake(db, every.id)?.status).toBe("pending");
    expect(getWake(db, every.id)?.next_due_at).toBe("2026-12-11T09:30:00.000Z");

    expect(cancelWake(db, every.id)).toBe(true);
    expect(cancelWake(db, every.id)).toBe(false);
    expect(listWakes(db, "canceled")).toHaveLength(1);
  });

  test("a hard stop mid-fire is repaired, and not fired twice", () => {
    const db = openDatabase(":memory:");
    const one = createWake(db, { kind: "at", prompt: "one", dueAt: "2026-12-11T09:00:00.000Z" });
    const every = createWake(db, {
      kind: "every",
      prompt: "two",
      intervalMinutes: 60,
      dueAt: "2026-12-11T09:00:00.000Z",
    });
    claimWake(db, one.id);
    claimWake(db, every.id);
    expect(recoverInterruptedWakes(db)).toBe(2);
    expect(getWake(db, one.id)?.status).toBe("failed");
    expect(getWake(db, one.id)?.note).toContain("stopped while this wake was firing");
    // The repeat survives the crash.
    expect(getWake(db, every.id)?.status).toBe("pending");
    expect(recoverInterruptedWakes(db)).toBe(0);
  });
});
