import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SAVE_GATHER_MS,
  SAVE_INTERVAL_MS,
  afterSave,
  createSaveQueue,
  keepCompleted,
  nextCampaignRow,
  sameRow,
  saveBody,
  type CampaignRowInput,
  type SavePatch,
  type SaveStatus,
} from "./save-queue";

type Call = { at: number; patch: SavePatch; resolve(value?: boolean): void; reject(error: unknown): void };

/** A queue on fake timers. Writes wait until the test answers them, unless `auto` answers them at once. */
function harness({ auto = true }: { auto?: boolean } = {}) {
  const calls: Call[] = [];
  const statuses: { status: SaveStatus; savedAt?: number; error?: unknown }[] = [];
  const queue = createSaveQueue({
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    write: (patch) =>
      new Promise<void | boolean>((resolve, reject) => {
        calls.push({ at: Date.now(), patch, resolve: (value) => resolve(value), reject });
        if (auto) resolve();
      }),
    onStatus: (status, info) => statuses.push({ status, ...info }),
  });
  return { queue, calls, statuses, last: () => calls[calls.length - 1] };
}

function row(lessonId: string, beatId: string, status: CampaignRowInput["status"] = "in_progress", latestCode = "") {
  return { lessonId, beatId, status, latestCode };
}

const START = 1_000_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createSaveQueue", () => {
  it("sends two course changes and rows for two modules in one write", async () => {
    const { queue, calls } = harness();
    queue.queueCourse();
    await vi.advanceTimersByTimeAsync(1000);
    queue.queueCampaign("leylines", row("leylines", "p2"));
    await vi.advanceTimersByTimeAsync(1000);
    queue.queueCourse();
    queue.queueCampaign("friends", row("friends", "p1"));
    queue.queueCampaign("leylines", row("leylines", "p3"));
    await vi.advanceTimersByTimeAsync(SAVE_INTERVAL_MS);
    expect(calls).toHaveLength(1);
    expect(calls[0].at).toBe(START + SAVE_GATHER_MS);
    expect(calls[0].patch).toEqual({
      course: true,
      campaign: { leylines: row("leylines", "p3"), friends: row("friends", "p1") },
    });
  });

  it("waits until the quiet spell's first change plus a few seconds", async () => {
    const { queue, calls } = harness();
    queue.queueCourse();
    await vi.advanceTimersByTimeAsync(SAVE_GATHER_MS - 1);
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(1);

    // Long after the last write, the next change also goes out a few seconds later, not 40.
    await vi.advanceTimersByTimeAsync(100_000);
    queue.queueCampaign("leylines", row("leylines", "p1"));
    const changedAt = Date.now();
    await vi.advanceTimersByTimeAsync(SAVE_INTERVAL_MS);
    expect(calls).toHaveLength(2);
    expect(calls[1].at).toBe(changedAt + SAVE_GATHER_MS);
  });

  it("keeps a change made during a write for the next window, 40 seconds after that write started", async () => {
    const { queue, calls } = harness({ auto: false });
    queue.queueCourse();
    await vi.advanceTimersByTimeAsync(SAVE_GATHER_MS);
    expect(calls).toHaveLength(1);
    const firstStarted = calls[0].at;

    await vi.advanceTimersByTimeAsync(1000);
    queue.queueCampaign("leylines", row("leylines", "p4"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(1); // one write in flight at a time
    calls[0].resolve();

    await vi.advanceTimersByTimeAsync(firstStarted + SAVE_INTERVAL_MS - 1 - Date.now());
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    expect(calls[1].at).toBe(firstStarted + SAVE_INTERVAL_MS);
    expect(calls[1].patch).toEqual({ campaign: { leylines: row("leylines", "p4") } });
  });

  it("never un-finishes a lesson, whether the finished row is waiting or already sent", async () => {
    const { queue, calls } = harness();
    queue.queueCampaign("leylines", row("leylines", "p8", "completed", "a"));
    queue.queueCampaign("leylines", row("leylines", "p8", "in_progress", "b"));
    await vi.advanceTimersByTimeAsync(SAVE_GATHER_MS);
    expect(calls[0].patch.campaign?.leylines).toEqual(row("leylines", "p8", "completed", "b"));

    // Running the last part again after the class has the finished row.
    queue.queueCampaign("leylines", row("leylines", "p8", "in_progress", "c"));
    await vi.advanceTimersByTimeAsync(SAVE_INTERVAL_MS);
    expect(calls[1].patch.campaign?.leylines).toEqual(row("leylines", "p8", "completed", "c"));

    // A different lesson starts in progress as usual.
    queue.queueCampaign("leylines", row("next-lesson", "p1"));
    await vi.advanceTimersByTimeAsync(SAVE_INTERVAL_MS);
    expect(calls[2].patch.campaign?.leylines).toEqual(row("next-lesson", "p1"));
  });

  it("keeps a lesson finished while its row is still on the way", async () => {
    const { queue, calls } = harness({ auto: false });
    queue.queueCampaign("leylines", row("leylines", "p8", "completed", "a"));
    await vi.advanceTimersByTimeAsync(SAVE_GATHER_MS);
    queue.queueCampaign("leylines", row("leylines", "p8", "in_progress", "b"));
    calls[0].resolve();
    await vi.advanceTimersByTimeAsync(SAVE_INTERVAL_MS);
    expect(calls[1].patch.campaign?.leylines).toEqual(row("leylines", "p8", "completed", "b"));
  });

  it("puts a failed write back under newer changes and tries again at the next slot", async () => {
    const { queue, calls, statuses } = harness({ auto: false });
    queue.queueCourse();
    queue.queueCampaign("leylines", row("leylines", "p8", "completed", "old"));
    queue.queueCampaign("friends", row("friends", "p2", "in_progress", "old"));
    await vi.advanceTimersByTimeAsync(SAVE_GATHER_MS);
    const firstStarted = calls[0].at;

    // Newer work arrives while the write is on its way, then the write fails.
    queue.queueCampaign("friends", row("friends", "p3", "in_progress", "new"));
    queue.queueCampaign("leylines", row("leylines", "p8", "in_progress", "new"));
    queue.queueCampaign("emberkeep", row("first-words", "p1"));
    const denied = { code: "permission-denied" };
    calls[0].reject(denied);
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses.at(-1)).toEqual({ status: "failed", error: denied });
    expect(queue.pending()).toBe(true);

    await vi.advanceTimersByTimeAsync(firstStarted + SAVE_INTERVAL_MS - 1 - Date.now());
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    expect(calls[1].patch).toEqual({
      course: true,
      campaign: {
        leylines: row("leylines", "p8", "completed", "new"),
        friends: row("friends", "p3", "in_progress", "new"),
        emberkeep: row("first-words", "p1"),
      },
    });
    calls[1].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses.at(-1)?.status).toBe("saved");
    expect(queue.pending()).toBe(false);
  });

  it("keeps retrying every slot while writes keep failing", async () => {
    const { queue, calls } = harness({ auto: false });
    queue.queueCourse();
    await vi.advanceTimersByTimeAsync(SAVE_GATHER_MS);
    calls[0].reject(new Error("offline"));
    await vi.advanceTimersByTimeAsync(SAVE_INTERVAL_MS);
    expect(calls).toHaveLength(2);
    calls[1].reject(new Error("offline"));
    await vi.advanceTimersByTimeAsync(SAVE_INTERVAL_MS);
    expect(calls).toHaveLength(3);
    expect(calls[2].at - calls[1].at).toBe(SAVE_INTERVAL_MS);
    expect(calls[2].patch).toEqual({ course: true });
  });

  it("reports pending, saving, then saved with the time", async () => {
    const { queue, calls, statuses } = harness({ auto: false });
    queue.queueCourse();
    queue.queueCourse();
    expect(statuses).toEqual([{ status: "pending" }]);
    await vi.advanceTimersByTimeAsync(SAVE_GATHER_MS);
    expect(statuses.at(-1)).toEqual({ status: "saving" });
    queue.queueCourse(); // still saving: the write on its way is what the student sees
    expect(statuses.at(-1)).toEqual({ status: "saving" });
    calls[0].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses.at(-1)).toEqual({ status: "pending" }); // the change made during the write still waits
    await vi.advanceTimersByTimeAsync(SAVE_INTERVAL_MS);
    calls[1].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses.at(-1)).toEqual({ status: "saved", savedAt: Date.now() });
  });

  it("stays failed when new work comes in after a failure, until a write works", async () => {
    const { queue, calls, statuses } = harness({ auto: false });
    queue.queueCourse();
    await vi.advanceTimersByTimeAsync(SAVE_GATHER_MS);
    calls[0].reject(new Error("offline"));
    await vi.advanceTimersByTimeAsync(0);
    queue.queueCampaign("leylines", row("leylines", "p1"));
    expect(statuses.at(-1)?.status).toBe("failed");
  });

  it("flushNow writes at once, ignoring the interval, and starts the 40 seconds over", async () => {
    const { queue, calls } = harness();
    queue.queueCourse();
    await vi.advanceTimersByTimeAsync(SAVE_GATHER_MS);
    await vi.advanceTimersByTimeAsync(5000);
    queue.queueCampaign("leylines", row("leylines", "p2"));
    await expect(queue.flushNow()).resolves.toBe(true);
    expect(calls).toHaveLength(2);
    const flushedAt = calls[1].at;
    expect(flushedAt).toBe(START + SAVE_GATHER_MS + 5000);

    await vi.advanceTimersByTimeAsync(1000);
    queue.queueCourse();
    await vi.advanceTimersByTimeAsync(flushedAt + SAVE_INTERVAL_MS - 1 - Date.now());
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(3);
  });

  it("flushNow lets the write on its way finish, then sends what came in since", async () => {
    const { queue, calls } = harness({ auto: false });
    queue.queueCourse();
    await vi.advanceTimersByTimeAsync(SAVE_GATHER_MS);
    queue.queueCampaign("leylines", row("leylines", "p2"));
    const flushed = queue.flushNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    calls[0].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(2);
    expect(calls[1].patch).toEqual({ campaign: { leylines: row("leylines", "p2") } });
    calls[1].resolve();
    await expect(flushed).resolves.toBe(true);
  });

  it("flushNow says so when the write fails, and the work still waits", async () => {
    const { queue, calls } = harness({ auto: false });
    queue.queueCourse();
    const flushed = queue.flushNow();
    calls[0].reject(new Error("offline"));
    await expect(flushed).resolves.toBe(false);
    expect(queue.pending()).toBe(true);
    await vi.advanceTimersByTimeAsync(SAVE_INTERVAL_MS);
    expect(calls).toHaveLength(2);
  });

  it("waits a full interval after a join or import write", async () => {
    const { queue, calls } = harness();
    queue.queueCourse();
    await vi.advanceTimersByTimeAsync(2000);
    queue.noteOneOffWrite();
    const oneOffAt = Date.now();
    await vi.advanceTimersByTimeAsync(SAVE_INTERVAL_MS - 1);
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].at).toBe(oneOffAt + SAVE_INTERVAL_MS);
  });

  it("does not use up the interval when there turned out to be nothing to send", async () => {
    const { queue, calls } = harness({ auto: false });
    queue.queueCourse();
    await vi.advanceTimersByTimeAsync(SAVE_GATHER_MS);
    calls[0].resolve(false);
    await vi.advanceTimersByTimeAsync(1000);
    queue.queueCourse();
    const changedAt = Date.now();
    await vi.advanceTimersByTimeAsync(SAVE_GATHER_MS);
    expect(calls).toHaveLength(2);
    expect(calls[1].at).toBe(changedAt + SAVE_GATHER_MS);
  });

  it("stop drops everything and cancels the timers", async () => {
    const { queue, calls, statuses } = harness({ auto: false });
    queue.queueCourse();
    await vi.advanceTimersByTimeAsync(SAVE_GATHER_MS);
    queue.queueCampaign("leylines", row("leylines", "p2"));
    const seen = statuses.length;
    queue.stop();
    calls[0].reject(new Error("signed out"));
    queue.queueCourse();
    await vi.advanceTimersByTimeAsync(SAVE_INTERVAL_MS * 3);
    expect(calls).toHaveLength(1);
    expect(statuses).toHaveLength(seen);
    expect(queue.pending()).toBe(false);
    await expect(queue.flushNow()).resolves.toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("writes nothing when nothing was queued", async () => {
    const { queue, calls, statuses } = harness();
    await vi.advanceTimersByTimeAsync(SAVE_INTERVAL_MS * 3);
    await expect(queue.flushNow()).resolves.toBe(true);
    expect(calls).toHaveLength(0);
    expect(statuses).toHaveLength(0);
    expect(queue.pending()).toBe(false);
  });

  it("treats a write that throws straight away like any failed write", async () => {
    const statuses: SaveStatus[] = [];
    let attempts = 0;
    const queue = createSaveQueue({
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      write: () => {
        attempts += 1;
        throw new Error("boom");
      },
      onStatus: (status) => statuses.push(status),
    });
    queue.queueCourse();
    await expect(queue.flushNow()).resolves.toBe(false);
    expect(statuses.at(-1)).toBe("failed");
    await vi.advanceTimersByTimeAsync(SAVE_INTERVAL_MS);
    expect(attempts).toBe(2);
  });
});

describe("keepCompleted and sameRow", () => {
  it("keeps finished only for the same lesson", () => {
    expect(keepCompleted(row("a", "p1"), row("a", "p9", "completed"))).toEqual(row("a", "p1", "completed"));
    expect(keepCompleted(row("b", "p1"), row("a", "p9", "completed"))).toEqual(row("b", "p1"));
    expect(keepCompleted(row("a", "p1"), row("a", "p9"))).toEqual(row("a", "p1"));
    expect(keepCompleted(row("a", "p1"), null)).toEqual(row("a", "p1"));
  });

  it("compares rows without the time they were saved", () => {
    expect(sameRow(row("a", "p1", "in_progress", "x"), { ...row("a", "p1", "in_progress", "x") })).toBe(true);
    expect(sameRow(row("a", "p1", "in_progress", "x"), row("a", "p1", "in_progress", "y"))).toBe(false);
    expect(sameRow(row("a", "p1"), row("a", "p1", "completed"))).toBe(false);
  });
});

describe("nextCampaignRow", () => {
  it("keeps a lesson the class has finished finished, while the part and code still update", () => {
    expect(nextCampaignRow(row("a", "p9", "completed"), row("a", "p9", "in_progress", "x"))).toEqual(
      row("a", "p9", "completed", "x"),
    );
    expect(nextCampaignRow(row("a", "p9", "completed"), row("b", "p1"))).toEqual(row("b", "p1"));
  });

  it("skips a row the class already has, whatever time it was saved", () => {
    const known = { ...row("a", "p2", "in_progress", "x"), updatedAt: "2026-12-02T10:00:00.000Z" };
    expect(nextCampaignRow(known, row("a", "p2", "in_progress", "x"))).toBeNull();
    // Running the last part of a finished lesson again, with the same code: nothing new for the class.
    expect(nextCampaignRow(row("a", "p9", "completed", "x"), row("a", "p9", "in_progress", "x"))).toBeNull();
    expect(nextCampaignRow(null, row("a", "p1"))).toEqual(row("a", "p1"));
  });
});

describe("saveBody", () => {
  const at = "2026-12-02T10:41:00.000Z";

  it("sends the course only when the class copy differs", () => {
    expect(saveBody({ course: true }, "new", "old", at)).toEqual({ course: true });
    expect(saveBody({ course: true }, "same", "same", at)).toBeNull();
    expect(saveBody({}, "new", "old", at)).toBeNull();
  });

  it("adds every waiting campaign row with the time of the write", () => {
    const patch = { course: true as const, campaign: { a: row("a", "p2"), b: row("b", "p1", "completed") } };
    const body = saveBody(patch, "x", "x", at);
    expect(body).toEqual({
      course: false,
      campaign: { a: { ...row("a", "p2"), updatedAt: at }, b: { ...row("b", "p1", "completed"), updatedAt: at } },
    });
  });
});

describe("afterSave", () => {
  const at = "2026-12-02T10:41:00.000Z";

  it("stamps the rows that went out and keeps a newer row queued during the write", () => {
    const sent = { a: { ...row("a", "p2"), updatedAt: at }, b: { ...row("b", "p1"), updatedAt: at } };
    const known = {
      a: { ...row("a", "p2"), updatedAt: "2026-12-02T10:40:58.000Z" },
      b: { ...row("b", "p3"), updatedAt: "2026-12-02T10:41:01.000Z" },
      c: { ...row("c", "p1"), updatedAt: "2026-12-01T09:00:00.000Z" },
    };
    expect(afterSave(known, sent)).toEqual({ a: sent.a, b: known.b, c: known.c });
    expect(afterSave(undefined, sent)).toEqual(sent);
    expect(afterSave(known, undefined)).toEqual(known);
  });
});
