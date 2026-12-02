/**
 * One queue for every save a student makes to the class: Intro to Python progress and campaign positions together.
 *
 * Firebase's free plan allows a set number of writes a day, so a student's browser sends at most one timed write
 * every 40 seconds, however much they do. Everything that changed in between rides along in that one write.
 * Hiding or closing the tab, and signing out, send what is waiting at once.
 *
 * This file has no Firebase in it. The caller hands in the clock, the timers and the write, so tests can run it with
 * fake timers.
 */

/** At most one timed write this often. */
export const SAVE_INTERVAL_MS = 40_000;
/** After a quiet spell, wait this long so a burst of changes (a Run, then Continue) lands in one write. */
export const SAVE_GATHER_MS = 5_000;

export type CampaignRowInput = {
  lessonId: string;
  beatId: string;
  status: "in_progress" | "completed";
  latestCode: string;
};

/** What one write carries: `course` means "send the course progress as it is when the write goes out". */
export type SavePatch = { course?: true; campaign?: Record<string, CampaignRowInput> };

export type SaveStatus = "idle" | "pending" | "saving" | "saved" | "failed";

export type SaveQueue = {
  queueCourse(): void;
  queueCampaign(moduleId: string, row: CampaignRowInput): void;
  /** Tab hidden, page closing, sign-out: write at once, ignoring the interval. True = nothing left unsaved. */
  flushNow(): Promise<boolean>;
  /** A join or import write just went out by itself: the next timed write waits a full interval after it. */
  noteOneOffWrite(): void;
  /** Something is waiting to be written, or a write is still on its way. */
  pending(): boolean;
  /** Drops everything and cancels the timers (the student signed out, or someone else signed in). */
  stop(): void;
};

export type SaveQueueDeps = {
  intervalMs?: number;
  gatherMs?: number;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /**
   * Sends one write. Throws when it fails (the error may carry a Firestore `code`). Resolving `false` means there
   * turned out to be nothing to send, so no write went out and the 40 seconds don't start over.
   */
  write(patch: SavePatch): Promise<void | boolean>;
  onStatus(status: SaveStatus, info: { savedAt?: number; error?: unknown }): void;
};

/**
 * A finished lesson stays finished. Running the last part again, or typing more code, must not tell the class the
 * lesson is back in progress. The part and the code still update.
 */
export function keepCompleted(
  row: CampaignRowInput,
  known: { lessonId: string; status: string } | null | undefined,
): CampaignRowInput {
  if (row.status === "completed" || !known || known.lessonId !== row.lessonId || known.status !== "completed") {
    return row;
  }
  return { ...row, status: "completed" };
}

/** The same row, leaving out when it was saved. */
export function sameRow(left: CampaignRowInput, right: CampaignRowInput): boolean {
  return (
    left.lessonId === right.lessonId &&
    left.beatId === right.beatId &&
    left.status === right.status &&
    left.latestCode === right.latestCode
  );
}

/**
 * The row to queue for a module, kept finished when the class has that lesson finished. Null when the class already
 * has exactly this row, so it isn't sent again.
 */
export function nextCampaignRow(
  known: CampaignRowInput | null | undefined,
  row: CampaignRowInput,
): CampaignRowInput | null {
  const next = keepCompleted(row, known);
  return known && sameRow(known, next) ? null : next;
}

/** A campaign row as the class stores it. */
export type SavedCampaignRow = CampaignRowInput & { updatedAt: string };

/** What one write from the queue holds: whether to send the course, and the campaign rows with their time. */
export type SaveBody = { course: boolean; campaign?: Record<string, SavedCampaignRow> };

/**
 * Turns what the queue hands over into one write. The course goes only when its text differs from what the class
 * has (`classCourseText`). Null when that leaves nothing to send, so no write goes out at all.
 */
export function saveBody(
  patch: SavePatch,
  courseText: string,
  classCourseText: string,
  updatedAt: string,
): SaveBody | null {
  const course = patch.course === true && courseText !== classCourseText;
  const rows = Object.entries(patch.campaign ?? {});
  if (!course && rows.length === 0) return null;
  const body: SaveBody = { course };
  if (rows.length > 0) {
    body.campaign = Object.fromEntries(rows.map(([moduleId, row]) => [moduleId, { ...row, updatedAt }]));
  }
  return body;
}

/**
 * The campaign rows this browser knows after a write went through. A newer row queued during the write is already
 * known and stays; rows that are still current get the time they were saved.
 */
export function afterSave(
  known: Record<string, SavedCampaignRow> | undefined,
  sent: Record<string, SavedCampaignRow> | undefined,
): Record<string, SavedCampaignRow> {
  const campaign = { ...known };
  for (const [moduleId, row] of Object.entries(sent ?? {})) {
    const current = campaign[moduleId];
    if (!current || sameRow(current, row)) campaign[moduleId] = row;
  }
  return campaign;
}

type Waiting = { course: boolean; campaign: Record<string, CampaignRowInput>; since: number };

/** Puts an older batch (one that failed) back under newer changes. Newer rows win, but never un-finish a lesson. */
function underNewer(older: Waiting, newer: Waiting): Waiting {
  const campaign = { ...older.campaign };
  for (const [moduleId, row] of Object.entries(newer.campaign)) {
    campaign[moduleId] = keepCompleted(row, older.campaign[moduleId]);
  }
  return { course: older.course || newer.course, campaign, since: Math.min(older.since, newer.since) };
}

function toPatch(waiting: Waiting): SavePatch {
  const patch: SavePatch = {};
  if (waiting.course) patch.course = true;
  if (Object.keys(waiting.campaign).length > 0) patch.campaign = { ...waiting.campaign };
  return patch;
}

export function createSaveQueue(deps: SaveQueueDeps): SaveQueue {
  const intervalMs = deps.intervalMs ?? SAVE_INTERVAL_MS;
  const gatherMs = deps.gatherMs ?? SAVE_GATHER_MS;
  let waiting: Waiting | null = null;
  let inFlight: SavePatch | null = null;
  let writing: Promise<boolean> | null = null;
  // Rows the class has, so a later row can't un-finish a lesson even after its batch went out.
  const written: Record<string, CampaignRowInput> = {};
  let lastWriteStartedAt = Number.NEGATIVE_INFINITY;
  let timer: unknown = null;
  let timerSet = false;
  let failed = false;
  let stopped = false;
  let status: SaveStatus = "idle";

  function report(next: SaveStatus, info: { savedAt?: number; error?: unknown } = {}) {
    if (stopped) return;
    // "saved" and "failed" carry news (a new time, a new error), so they are always passed on.
    if (next === status && next !== "saved" && next !== "failed") return;
    status = next;
    deps.onStatus(next, info);
  }

  function cancelTimer() {
    if (timerSet) deps.clearTimer(timer);
    timerSet = false;
    timer = null;
  }

  function schedule() {
    if (stopped || writing || !waiting || timerSet) return;
    const due = Math.max(waiting.since + gatherMs, lastWriteStartedAt + intervalMs);
    timerSet = true;
    timer = deps.setTimer(() => {
      timerSet = false;
      timer = null;
      void run();
    }, Math.max(0, due - deps.now()));
  }

  function box(): Waiting {
    if (!waiting) waiting = { course: false, campaign: {}, since: deps.now() };
    return waiting;
  }

  function changed() {
    // A failed save is still waiting under the new change, so "failed" stays until a write works.
    if (!writing) report(failed ? "failed" : "pending");
    schedule();
  }

  async function settle(
    batch: Waiting,
    patch: SavePatch,
    started: { at: number; before: number },
    sent: Promise<void | boolean>,
  ) {
    let ok = false;
    let error: unknown;
    try {
      const result = await sent;
      ok = true;
      // Nothing went out, so this didn't use up the 40 seconds.
      if (result === false && lastWriteStartedAt === started.at) lastWriteStartedAt = started.before;
    } catch (caught) {
      error = caught;
    }
    inFlight = null;
    writing = null;
    if (stopped) return ok;
    if (ok) {
      Object.assign(written, patch.campaign ?? {});
      failed = false;
      if (waiting) report("pending");
      else report("saved", { savedAt: deps.now() });
    } else {
      waiting = waiting ? underNewer(batch, waiting) : batch;
      failed = true;
      report("failed", { error });
    }
    schedule();
    return ok && !waiting;
  }

  function run(): Promise<boolean> {
    cancelTimer();
    const batch = waiting;
    if (stopped || !batch) return Promise.resolve(true);
    if (writing) return writing;
    waiting = null;
    const patch = toPatch(batch);
    inFlight = patch;
    const started = { at: deps.now(), before: lastWriteStartedAt };
    lastWriteStartedAt = started.at;
    report("saving");
    let sent: Promise<void | boolean>;
    try {
      sent = Promise.resolve(deps.write(patch));
    } catch (error) {
      sent = Promise.reject(error);
    }
    writing = settle(batch, patch, started, sent);
    return writing;
  }

  return {
    queueCourse() {
      if (stopped) return;
      box().course = true;
      changed();
    },

    queueCampaign(moduleId, row) {
      if (stopped) return;
      const known = waiting?.campaign[moduleId] ?? inFlight?.campaign?.[moduleId] ?? written[moduleId];
      box().campaign[moduleId] = keepCompleted({ ...row }, known);
      changed();
    },

    async flushNow() {
      // One write at a time: let the one on its way finish, then send what came in since.
      while (writing) await writing;
      if (stopped || !waiting) return true;
      return run();
    },

    noteOneOffWrite() {
      if (stopped) return;
      lastWriteStartedAt = deps.now();
      if (timerSet) {
        cancelTimer();
        schedule();
      }
    },

    pending() {
      return !stopped && (waiting !== null || writing !== null);
    },

    stop() {
      stopped = true;
      cancelTimer();
      waiting = null;
      inFlight = null;
    },
  };
}
