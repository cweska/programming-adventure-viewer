/**
 * Teacher marks: work a teacher counts as done for one student, on top of what the student did (adjustments/{uid}
 * in Firestore, read by session.ts). Client-safe and pure, with no Firebase import, so course pages can use it.
 *
 * Marks only change what the student SEES (a ✓, "Next up", a note). They are never written into the student's own
 * progress: a mark saved there would come back from the other copy at every sign-in, so the teacher's Undo could
 * never take it away. That is why the status functions in progress.ts take marks as a separate, optional argument,
 * and why anything that saves (a tested-out unit, the Readiness date, a read flag) works from earned progress only.
 *
 * Keys are course paths, as itemKey and exerciseKey build them (every id is a slug, so "/" only ever separates):
 *   "unit"                   the whole unit: every core (not optional) item in it counts as done
 *   "unit/item"              one item (for a required test-out form, its "<form>-questions" quiz too); never an
 *                            optional test-out form or its questions (takesMarks)
 *   "unit/item/exercise"     one task of a lesson (ignored on other kinds of item)
 */
import { useSyncExternalStore } from "react";
import type { ProgressItem } from "./progress";

export type TeacherMark = {
  /** When the teacher marked it (ISO time). */
  at: string;
  /** The teacher's email, lower case. */
  by: string;
  /** The teacher's name, when the account has one. */
  byName?: string;
};

/** A student's course marks, by path. */
export type CourseMarks = Readonly<Record<string, TeacherMark>>;

/** A student's campaign marks: "module" (every lesson in it) or "module/lesson". */
export type CampaignMarks = Readonly<Record<string, TeacherMark>>;

export const NO_MARKS: CourseMarks = Object.freeze({});

/** "unit", "unit/item" or "unit/item/exercise". */
export function markPath(unitId: string, itemId?: string, exerciseId?: string): string {
  if (itemId === undefined) return unitId;
  return exerciseId === undefined ? `${unitId}/${itemId}` : `${unitId}/${itemId}/${exerciseId}`;
}

const COURSE_PATH = /^[a-z0-9-]+(\/[a-z0-9-]+){0,2}$/;
/** Campaign paths: "module" or "module/lesson". */
const CAMPAIGN_PATH = /^[^/]+(\/[^/]+)?$/;
const MAX_TEXT = 200;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_TEXT ? value : undefined;
}

/** One mark, cleaned: only the fields a mark has. Null when it isn't one. */
function cleanMark(value: unknown): TeacherMark | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entry = value as Record<string, unknown>;
  const at = text(entry.at);
  const by = text(entry.by);
  if (!at || !by) return null;
  const byName = text(entry.byName);
  return byName ? { at, by, byName } : { at, by };
}

function cleanMarks(value: unknown, path: RegExp): CourseMarks {
  if (!value || typeof value !== "object" || Array.isArray(value)) return NO_MARKS;
  const marks: Record<string, TeacherMark> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const mark = path.test(key) ? cleanMark(entry) : null;
    if (mark) marks[key] = mark;
  }
  return Object.keys(marks).length === 0 ? NO_MARKS : Object.freeze(marks);
}

/**
 * Course marks as they came from the class, with anything that isn't a mark on a course path dropped. The document
 * is written by teachers, but the rules can't check each entry, so nothing in it is trusted as it is.
 */
export function normalizeMarks(value: unknown): CourseMarks {
  return cleanMarks(value, COURSE_PATH);
}

/** Campaign marks ("module" or "module/lesson"), cleaned the same way. */
export function normalizeCampaignMarks(value: unknown): CampaignMarks {
  return cleanMarks(value, CAMPAIGN_PATH);
}

type MarkedItem = Pick<ProgressItem, "id" | "kind" | "optional">;

/**
 * Whether a teacher can mark an item complete. Not an optional test-out form (a unit's Quick Check, or the Readiness
 * Check's extra forms and re-check) or its questions ("<form>-questions"): those are the student's own check of what
 * they know, and a mark can't pass one for them, so it would only tick its tasks. A required form (the Readiness
 * Check's Part 1 A) and its questions can be marked.
 */
export function takesMarks(item: MarkedItem): boolean {
  if (!item.optional) return true;
  return item.kind !== "testout" && !(item.kind === "quiz" && item.id.endsWith("-questions"));
}

/**
 * The mark that makes an item count as done: its own; else the unit's, when the item is core (not optional); else,
 * for a form's questions quiz ("<form>-questions"), its form's (a form is passed with its questions). An item that
 * takes no marks (takesMarks) has none, even if one was saved for it.
 */
export function itemMark(marks: CourseMarks, unitId: string, item: MarkedItem): TeacherMark | undefined {
  if (!takesMarks(item)) return undefined;
  const own = marks[markPath(unitId, item.id)];
  if (own) return own;
  if (!item.optional) {
    const unit = marks[markPath(unitId)];
    if (unit) return unit;
  }
  if (item.kind === "quiz" && item.id.endsWith("-questions")) {
    return marks[markPath(unitId, item.id.slice(0, -"-questions".length))];
  }
  return undefined;
}

/** Whether the teacher counts an item of this unit as done (itemMark), asked by its id, as readiness.ts asks. */
export function markedById(marks: CourseMarks, unitId: string, items: readonly MarkedItem[]): (id: string) => boolean {
  return (id) => {
    const found = items.find((item) => item.id === id);
    return found !== undefined && itemMark(marks, unitId, found) !== undefined;
  };
}

/**
 * The mark that makes one task count as done: a lesson exercise's own mark (task marks are for lessons only; on any
 * other kind of item they are ignored), else the item's (itemMark).
 */
export function taskMark(
  marks: CourseMarks,
  unitId: string,
  item: MarkedItem,
  exerciseId?: string,
): TeacherMark | undefined {
  if (item.kind === "lesson" && exerciseId !== undefined) {
    const own = marks[markPath(unitId, item.id, exerciseId)];
    if (own) return own;
  }
  return itemMark(marks, unitId, item);
}

/* ------------------------------------------------------------------------------------------------ */
/* The signed-in student's marks, in memory only                                                     */
/* ------------------------------------------------------------------------------------------------ */

// Never saved in the browser: on a shared computer, nothing of one student's marks is left for the next.
let current: CourseMarks = NO_MARKS;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of [...listeners]) listener();
}

/** The signed-in student's marks, from the class (session.ts). */
export function setCourseMarks(marks: CourseMarks): void {
  if (marks === current) return;
  current = marks;
  emit();
}

/** No marks: signed out, someone else signed in, or the marks couldn't be read. */
export function clearCourseMarks(): void {
  setCourseMarks(NO_MARKS);
}

export function getCourseMarks(): CourseMarks {
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function serverMarks(): CourseMarks {
  return NO_MARKS;
}

/** The signed-in student's marks, live. None during the server render and hydration, and with accounts off. */
export function useCourseMarks(): CourseMarks {
  return useSyncExternalStore(subscribe, getCourseMarks, serverMarks);
}
