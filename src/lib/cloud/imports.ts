/**
 * Records of work a student brought into their class account from outside it: work saved on this computer before
 * they signed in, work set aside on a shared computer, or a progress file. The teacher sees them under the
 * student's name, so a lot of work arriving at once has an explanation.
 *
 * Each record says how much the import added over what the class already had. Pure: no Firebase, no browser.
 */
import type { CourseProgress } from "../course/contracts";
import { courseWorkSummary } from "../course/progress-summary";

export type ImportSource = "this-computer" | "set-aside" | "file";

export type ImportRecord = {
  at: string;
  source: ImportSource;
  /** Intro to Python tasks the class copy didn't have done. */
  tasksDone: number;
  /** Quizzes the class copy didn't have taken. */
  quizzes: number;
  /** Campaign modules the import moved further along. */
  campaign: number;
  /** Whose file it was, when that wasn't the student's own. */
  fileOwner?: string;
};

/** `progress/{uid}.imports`: id → record. A map, so one write can add a record and drop old ones. */
export type ImportRecords = Record<string, ImportRecord>;

/** The most records a student's document keeps. Older ones are dropped in the same write that adds one. */
export const MAX_IMPORTS = 20;

const SOURCES: readonly ImportSource[] = ["this-computer", "set-aside", "file"];

/** A record's id: its time with only the digits kept, so Firestore takes it as a map key and it sorts by time. */
export function importId(at: string): string {
  return at.replace(/\D/g, "") || "0";
}

/** How much `after` (the course with the import in it) adds over `before` (the class copy). */
export function importRecord(input: {
  source: ImportSource;
  at: string;
  before: CourseProgress | null;
  after: CourseProgress;
  /** Campaign modules whose class row the import moves further along. */
  campaign: number;
  fileOwner?: string;
}): ImportRecord {
  const after = courseWorkSummary(input.after, []);
  const before = input.before ? courseWorkSummary(input.before, []) : { tasksDone: 0, quizzesTaken: 0 };
  const record: ImportRecord = {
    at: input.at,
    source: input.source,
    tasksDone: Math.max(0, after.tasksDone - before.tasksDone),
    quizzes: Math.max(0, after.quizzesTaken - before.quizzesTaken),
    campaign: Math.max(0, input.campaign),
  };
  if (input.fileOwner) record.fileOwner = input.fileOwner;
  return record;
}

/**
 * True when the import added work the teacher sees counted. One that only brought code, settings or pages read is
 * not worth a record: an "Imported" tag with nothing in it would only puzzle the teacher.
 */
export function importAddsWork(record: ImportRecord): boolean {
  return record.tasksDone > 0 || record.quizzes > 0 || record.campaign > 0;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** One record, or null when it is broken. */
function cleanRecord(raw: unknown): ImportRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const entry = raw as Record<string, unknown>;
  if (typeof entry.at !== "string" || !SOURCES.includes(entry.source as ImportSource)) return null;
  const record: ImportRecord = {
    at: entry.at,
    source: entry.source as ImportSource,
    tasksDone: count(entry.tasksDone),
    quizzes: count(entry.quizzes),
    campaign: count(entry.campaign),
  };
  if (typeof entry.fileOwner === "string" && entry.fileOwner) record.fileOwner = entry.fileOwner;
  return record;
}

/** The records in a class document, with anything broken left out (the document is written by a browser). */
export function normalizeImports(value: unknown): ImportRecords {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const records: ImportRecords = {};
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    const record = cleanRecord(raw);
    if (record) records[id] = record;
  }
  return records;
}

/** Newest first. Ids are digits of the time, so a longer id is a later year and equal lengths compare as text. */
function newestFirst(left: string, right: string): number {
  if (left.length !== right.length) return right.length - left.length;
  return left < right ? 1 : left > right ? -1 : 0;
}

/**
 * The ids to remove when `newId` is added, so the document keeps the `max` newest records. Only ids already in the
 * document are listed (the new one always stays).
 */
export function importsToDrop(
  existing: Readonly<Record<string, unknown>> | undefined,
  newId: string,
  max = MAX_IMPORTS,
): string[] {
  const ids = Object.keys(existing ?? {}).filter((id) => id !== newId);
  const keep = Math.max(0, max - 1);
  return ids.sort(newestFirst).slice(keep);
}

/** The records a document keeps after a write that adds one and drops others. */
export function importsAfter(
  existing: Readonly<ImportRecords> | undefined,
  added: { id: string; record: ImportRecord },
  dropped: readonly string[],
): ImportRecords {
  const kept: ImportRecords = { ...existing };
  for (const id of dropped) delete kept[id];
  kept[added.id] = added.record;
  return kept;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function sourceText(record: ImportRecord): string {
  switch (record.source) {
    case "this-computer":
      return "from this computer";
    case "set-aside":
      return "set aside on a shared computer";
    case "file":
      return record.fileOwner ? `from a file (${record.fileOwner})` : "from a file";
  }
}

/** "Dec 2, 10:41 AM" in the reader's own clock. */
export function importTime(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  return date.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** "Dec 2, 10:41 · from this computer: 12 tasks, 3 quizzes, 1 adventure" */
export function importLine(record: ImportRecord, when: (at: string) => string = importTime): string {
  const counts = [
    plural(record.tasksDone, "task", "tasks"),
    plural(record.quizzes, "quiz", "quizzes"),
    plural(record.campaign, "adventure", "adventures"),
  ];
  return `${when(record.at)} · ${sourceText(record)}: ${counts.join(", ")}`;
}

/** Every record in a class document as a line for the teacher, newest first. */
export function importLines(
  value: unknown,
  when: (at: string) => string = importTime,
): { id: string; text: string }[] {
  const records = normalizeImports(value);
  return Object.keys(records)
    .sort(newestFirst)
    .map((id) => ({ id, text: importLine(records[id], when) }));
}

/* ------------------------------------------------------------------------------------------------ */
/* An import waiting for the next sync                                                               */
/* ------------------------------------------------------------------------------------------------ */

/**
 * sessionStorage key for an import that a reload comes between: the work is added to this browser, the page
 * reloads, and the sync after the reload sends this record. The record is made before the reload, against the class
 * copy as it was then: after the reload, another tab may send the work first, and the class copy would then show
 * nothing new. sessionStorage belongs to one tab, so only the tab that did the import sends its record.
 */
export const PENDING_IMPORT_KEY = "emberkeep-pending-import";

export type PendingImport = { uid: string; record: ImportRecord };

export function rememberPendingImport(store: Pick<Storage, "setItem"> | null, pending: PendingImport): boolean {
  if (!store) return false;
  try {
    store.setItem(PENDING_IMPORT_KEY, JSON.stringify(pending));
    return true;
  } catch {
    return false;
  }
}

/** The import waiting for this student, or null. One left by another account, or a broken one, is thrown away. */
export function readPendingImport(
  store: Pick<Storage, "getItem" | "removeItem"> | null,
  uid: string,
): PendingImport | null {
  if (!store) return null;
  let raw: unknown;
  try {
    const text = store.getItem(PENDING_IMPORT_KEY);
    if (!text) return null;
    raw = JSON.parse(text);
  } catch {
    forgetPendingImport(store);
    return null;
  }
  const entry = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const record = entry.uid === uid ? cleanRecord(entry.record) : null;
  if (!record) {
    forgetPendingImport(store);
    return null;
  }
  return { uid, record };
}

export function forgetPendingImport(store: Pick<Storage, "removeItem"> | null): void {
  try {
    store?.removeItem(PENDING_IMPORT_KEY);
  } catch {
    // Storage blocked: there is nothing saved to forget.
  }
}
