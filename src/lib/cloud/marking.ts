/**
 * Teacher marks as they are written: who a mark is for, the mark itself, the writes it takes, and the Teacher view's
 * own copy of the marks documents while a write is on its way. Pure: client.ts sends the writes.
 */
import type { TeacherMark } from "../course/marks";
import type { AdjustmentsDoc } from "./client";

/** Which map of adjustments/{uid} a mark goes in. */
export type MarkArea = "course" | "campaign";

/** One thing to mark: a course path ("unit", "unit/item", "unit/item/task") or a campaign path ("module/lesson"). */
export type MarkTarget = { area: MarkArea; key: string };

/** One thing to mark for one student. */
export type MarkEntry = MarkTarget & { uid: string };

/** The teacher making the mark, as the sign-in knows them. */
export type MarkingTeacher = { email: string; displayName?: string };

/** A student's marks to add in one write: their key → the mark, per map. */
export type MarkWrite = { uid: string; course?: Record<string, TeacherMark>; campaign?: Record<string, TeacherMark> };

const MAX_NAME = 100;

/**
 * The mark a teacher makes now. `by` is their email in lower case: the rules check `updatedBy` against it, and
 * normalizeMarks drops a mark with no `by`. The name is only for showing, so a long one is cut short.
 */
export function teacherMark(teacher: MarkingTeacher, at: string): TeacherMark {
  const by = teacher.email.trim().toLowerCase();
  const byName = (teacher.displayName ?? "").trim().slice(0, MAX_NAME);
  return byName && byName !== by ? { at, by, byName } : { at, by };
}

/** One write per student, in the order they first come up, with every key of theirs in it. */
export function markWrites(entries: readonly MarkEntry[], mark: TeacherMark): MarkWrite[] {
  const writes = new Map<string, MarkWrite>();
  for (const entry of entries) {
    let write = writes.get(entry.uid);
    if (!write) {
      write = { uid: entry.uid };
      writes.set(entry.uid, write);
    }
    write[entry.area] = { ...write[entry.area], [entry.key]: mark };
  }
  return [...writes.values()];
}

/**
 * The entries already saved once the first `students` writes went through (writes go in markWrites order), so a
 * bulk mark that stopped partway can tell what is saved from what isn't.
 */
export function entriesWritten(entries: readonly MarkEntry[], students: number): MarkEntry[] {
  const order = markWrites(entries, { at: "", by: "" }).map((write) => write.uid);
  const saved = new Set(order.slice(0, Math.max(0, students)));
  return entries.filter((entry) => saved.has(entry.uid));
}

/** `list` cut into runs of at most `size` (bulk marking sends one batch per run). */
export function inBatches<T>(list: readonly T[], size: number): T[][] {
  const step = Math.max(1, Math.floor(size));
  const batches: T[][] = [];
  for (let start = 0; start < list.length; start += step) batches.push(list.slice(start, start + step));
  return batches;
}

/** The marks documents by student uid. */
export function adjustmentsByUid(docs: readonly AdjustmentsDoc[]): Record<string, AdjustmentsDoc> {
  return Object.fromEntries(docs.map((doc) => [doc.uid, doc]));
}

/** The marks documents with `mark` added for each entry: what the class will hold once the write is through. */
export function withMarks(
  adjustments: Readonly<Record<string, AdjustmentsDoc>>,
  entries: readonly MarkEntry[],
  mark: TeacherMark,
): Record<string, AdjustmentsDoc> {
  const next = { ...adjustments };
  for (const write of markWrites(entries, mark)) {
    const doc = next[write.uid];
    next[write.uid] = {
      ...doc,
      uid: write.uid,
      ...(write.course ? { course: { ...doc?.course, ...write.course } } : {}),
      ...(write.campaign ? { campaign: { ...doc?.campaign, ...write.campaign } } : {}),
      updatedAt: mark.at,
      updatedBy: mark.by,
    };
  }
  return next;
}

/**
 * The marks documents without the entries' marks. With `onlyAt`, only a mark made at that time goes, so taking back
 * a write that failed never removes a mark someone made earlier.
 */
export function withoutMarks(
  adjustments: Readonly<Record<string, AdjustmentsDoc>>,
  entries: readonly MarkEntry[],
  onlyAt?: string,
): Record<string, AdjustmentsDoc> {
  const next = { ...adjustments };
  for (const entry of entries) {
    const doc = next[entry.uid];
    const marks = doc?.[entry.area];
    const mark = marks?.[entry.key];
    if (!doc || !marks || !mark || (onlyAt !== undefined && mark.at !== onlyAt)) continue;
    const rest = { ...marks };
    delete rest[entry.key];
    next[entry.uid] = { ...doc, [entry.area]: rest };
  }
  return next;
}
