/**
 * Marking in the Teacher view, worked out without the page: one student's tree of what can be marked complete, how
 * each thing stands for them, who a bulk mark is for (and who it skips), and the lines the teacher reads. Pure.
 *
 * Every thing a teacher can mark is in one of four states for a student:
 *   earned   the student did it themselves: "Done", and nothing to mark
 *   marked   a teacher marked this very thing: who and when, and Undo (in the campaign, even once the student is past
 *            it, since the mark is what moved them on)
 *   covered  it counts as done through another mark (the whole unit, the whole item, a later lesson, every task)
 *   open     not done yet: how far the student is, and "Mark complete"
 */
import type { CourseProgress } from "../course/contracts";
import {
  itemMark,
  markPath,
  takesMarks,
  type CampaignMarks,
  type CourseMarks,
  type TeacherMark,
} from "../course/marks";
import { itemStatus, taskRow, unitProgress, type ProgressItem, type ProgressUnit } from "../course/progress";
import { markedLessons, outlineLessons, rank, type CampaignModuleOutline } from "../lesson/position";
import type { CampaignRow } from "./client";
import type { MarkArea, MarkEntry, MarkTarget } from "./marking";
import { campaignCell, campaignCellText, type ReportRow } from "./report";

export type MarkLevel = "unit" | "item" | "task" | "module" | "lesson";

export type MarkState =
  | { kind: "earned"; text: string }
  | { kind: "marked"; mark: TeacherMark }
  | { kind: "covered"; text: string }
  | { kind: "open"; text: string };

export type MarkNode = {
  target: MarkTarget;
  level: MarkLevel;
  label: string;
  /** An optional item: marking the whole unit doesn't cover it. */
  optional?: boolean;
  state: MarkState;
  children: MarkNode[];
};

const DONE: MarkState = { kind: "earned", text: "Done" };
const TESTED_OUT: MarkState = { kind: "earned", text: "Tested out" };

/** A task's name: its title, or "Task 2" when the outline has none. */
export function taskLabel(exercise: { title?: string }, index: number): string {
  return exercise.title?.trim() || `Task ${index + 1}`;
}

function itemLabel(item: ProgressItem): string {
  return item.title?.trim() || item.id;
}

/** A unit's items a teacher can mark: not the optional test-out forms or their questions (takesMarks). */
function markableItems(unit: ProgressUnit): ProgressItem[] {
  return unit.items.filter(takesMarks);
}

/** A lesson's tasks (the only items whose tasks a teacher marks one by one). */
function markableTasks(item: ProgressItem): readonly { id: string; title?: string }[] {
  return item.kind === "lesson" ? (item.exercises ?? []) : [];
}

/* ------------------------------------------------------------------------------------------------ */
/* Intro to Python                                                                                   */
/* ------------------------------------------------------------------------------------------------ */

function unitState(unit: ProgressUnit, course: CourseProgress, marks: CourseMarks): MarkState {
  const earned = unitProgress(unit, course);
  if (earned.complete) return earned.testedOut ? TESTED_OUT : DONE;
  const own = marks[markPath(unit.id)];
  if (own) return { kind: "marked", mark: own };
  const shown = unitProgress(unit, course, marks);
  if (shown.complete) return { kind: "covered", text: `Done (${shown.marked} marked)` };
  if (!shown.started) return { kind: "open", text: "Not started" };
  const marked = shown.marked > 0 ? ` (${shown.marked} marked)` : "";
  return { kind: "open", text: `${shown.done} of ${shown.total} done${marked}` };
}

function itemState(unit: ProgressUnit, item: ProgressItem, course: CourseProgress, marks: CourseMarks): MarkState {
  const earned = itemStatus(unit.id, item, course, unit.items);
  if (earned === "done") return DONE;
  if (earned === "tested-out") return TESTED_OUT;
  const own = marks[markPath(unit.id, item.id)];
  if (own) return { kind: "marked", mark: own };
  if (itemMark(marks, unit.id, item)) {
    // Not its own mark: the whole unit's, or (for a required form's questions) the form's.
    const text = !item.optional && marks[markPath(unit.id)] ? "Marked with the whole unit" : "Marked with its form";
    return { kind: "covered", text };
  }
  const shown = itemStatus(unit.id, item, course, unit.items, marks);
  if (shown === "done") return { kind: "covered", text: "Done (tasks marked)" };
  const tasks = markableTasks(item);
  if (tasks.length > 0 && shown === "in-progress") {
    const count = taskRow(unit.id, item, unit.items, course, marks).shown.filter(Boolean).length;
    return { kind: "open", text: `${count} of ${tasks.length} tasks done` };
  }
  return { kind: "open", text: shown === "in-progress" ? "In progress" : "Not started" };
}

function taskState(
  unit: ProgressUnit,
  item: ProgressItem,
  exerciseId: string,
  course: CourseProgress,
  marks: CourseMarks,
  itemEarned: MarkState,
): MarkState {
  if (course.exercises[markPath(unit.id, item.id, exerciseId)]?.done) return DONE;
  // A lesson the student tested out of is theirs, task by task.
  if (itemEarned.kind === "earned" && itemEarned.text === "Tested out") return TESTED_OUT;
  const own = marks[markPath(unit.id, item.id, exerciseId)];
  if (own) return { kind: "marked", mark: own };
  if (itemMark(marks, unit.id, item)) {
    const text = marks[markPath(unit.id, item.id)] ? "Marked with the whole item" : "Marked with the whole unit";
    return { kind: "covered", text };
  }
  return { kind: "open", text: "Not done yet" };
}

function itemNode(unit: ProgressUnit, item: ProgressItem, course: CourseProgress, marks: CourseMarks): MarkNode {
  const state = itemState(unit, item, course, marks);
  return {
    target: { area: "course", key: markPath(unit.id, item.id) },
    level: "item",
    label: itemLabel(item),
    ...(item.optional ? { optional: true } : {}),
    state,
    children: markableTasks(item).map((exercise, index) => ({
      target: { area: "course", key: markPath(unit.id, item.id, exercise.id) },
      level: "task",
      label: taskLabel(exercise, index),
      state: taskState(unit, item, exercise.id, course, marks, state),
      children: [],
    })),
  };
}

/**
 * Every unit, the items a teacher can mark in it, and each lesson's tasks, as they stand for one student. A unit's
 * optional test-out forms and their questions are left out: a mark can't pass them (takesMarks).
 */
export function courseTree(units: readonly ProgressUnit[], course: CourseProgress, marks: CourseMarks): MarkNode[] {
  return units.map((unit) => ({
    target: { area: "course", key: markPath(unit.id) },
    level: "unit",
    label: unit.title,
    state: unitState(unit, course, marks),
    children: markableItems(unit).map((item) => itemNode(unit, item, course, marks)),
  }));
}

/* ------------------------------------------------------------------------------------------------ */
/* The campaign                                                                                      */
/* ------------------------------------------------------------------------------------------------ */

function lessonState(
  module: CampaignModuleOutline,
  index: number,
  row: CampaignRow | null | undefined,
  marks: CampaignMarks,
): MarkState {
  const lesson = module.lessons[index];
  // The mark comes before the student's place: the mark is what moves their place past the lesson (the Player opens
  // the next one), so a place past it can't say they did it themselves, and the mark keeps its Undo.
  const own = marks[`${module.id}/${lesson.id}`];
  if (own) return { kind: "marked", mark: own };
  const place = row ? rank(row, outlineLessons(module)) : null;
  // Lessons go in order: a student in a later lesson finished this one.
  if (place && (place[0] > index || (place[0] === index && place[2] === 1))) return DONE;
  const { lessonIds, moduleMarked } = markedLessons(module.id, marks);
  if (moduleMarked) return { kind: "covered", text: "Marked with the whole module" };
  if (module.lessons.slice(index + 1).some((later) => lessonIds.has(later.id))) {
    return { kind: "covered", text: "Marked with a later lesson" };
  }
  if (place && place[0] === index) {
    return { kind: "open", text: `In progress · part ${place[1] + 1} of ${lesson.beats.length}` };
  }
  return { kind: "open", text: "Not started" };
}

function moduleState(
  module: CampaignModuleOutline,
  row: CampaignRow | null | undefined,
  marks: CampaignMarks,
): MarkState {
  // As with a lesson: a module mark is what lets the student finish the module, so it shows while it is there.
  const mark = marks[module.id];
  if (mark) return { kind: "marked", mark };
  const own = campaignCell(module, row);
  if (own.state === "done") return DONE;
  const shown = campaignCell(module, row, marks);
  if (shown.state === "done") return { kind: "covered", text: "Done (last lesson marked)" };
  return { kind: "open", text: campaignCellText(shown) };
}

/** Every campaign module with lessons, and its lessons, as they stand for one student. */
export function campaignTree(
  modules: readonly CampaignModuleOutline[],
  rows: Readonly<Record<string, CampaignRow>> | undefined,
  marks: CampaignMarks,
): MarkNode[] {
  return modules
    .filter((module) => module.lessons.length > 0)
    .map((module) => ({
      target: { area: "campaign", key: module.id },
      level: "module",
      label: module.title,
      state: moduleState(module, rows?.[module.id], marks),
      children: module.lessons.map((lesson, index) => ({
        target: { area: "campaign", key: `${module.id}/${lesson.id}` },
        level: "lesson",
        label: lesson.title,
        state: lessonState(module, index, rows?.[module.id], marks),
        children: [],
      })),
    }));
}

/** One student's whole tree, from their row in the report. */
export function markTree(
  row: ReportRow,
  units: readonly ProgressUnit[],
  modules: readonly CampaignModuleOutline[],
): { course: MarkNode[]; campaign: MarkNode[] } {
  return {
    course: courseTree(units, row.course, row.marks.course),
    campaign: campaignTree(modules, row.doc.campaign, row.marks.campaign),
  };
}

/* ------------------------------------------------------------------------------------------------ */
/* One thing, found by its key                                                                       */
/* ------------------------------------------------------------------------------------------------ */

type Found =
  | { area: "course"; unit: ProgressUnit; item?: ProgressItem; task?: { id: string; title?: string; index: number } }
  | { area: "campaign"; module: CampaignModuleOutline; lessonIndex?: number };

function find(
  target: MarkTarget,
  units: readonly ProgressUnit[],
  modules: readonly CampaignModuleOutline[],
): Found | null {
  const parts = target.key.split("/");
  if (target.area === "course") {
    const unit = units.find((entry) => entry.id === parts[0]);
    if (!unit || parts.length > 3) return null;
    if (parts.length === 1) return { area: "course", unit };
    const item = markableItems(unit).find((entry) => entry.id === parts[1]);
    if (!item) return null;
    if (parts.length === 2) return { area: "course", unit, item };
    const index = markableTasks(item).findIndex((exercise) => exercise.id === parts[2]);
    return index < 0 ? null : { area: "course", unit, item, task: { ...markableTasks(item)[index], index } };
  }
  const module = modules.find((entry) => entry.id === parts[0]);
  if (!module || module.lessons.length === 0 || parts.length > 2) return null;
  if (parts.length === 1) return { area: "campaign", module };
  const lessonIndex = module.lessons.findIndex((lesson) => lesson.id === parts[1]);
  return lessonIndex < 0 ? null : { area: "campaign", module, lessonIndex };
}

/** How one thing stands for one student. Null when the key names nothing in the outline. */
export function markState(
  target: MarkTarget,
  row: ReportRow,
  units: readonly ProgressUnit[],
  modules: readonly CampaignModuleOutline[],
): MarkState | null {
  const found = find(target, units, modules);
  if (!found) return null;
  if (found.area === "campaign") {
    const campaignRow = row.doc.campaign?.[found.module.id];
    return found.lessonIndex === undefined
      ? moduleState(found.module, campaignRow, row.marks.campaign)
      : lessonState(found.module, found.lessonIndex, campaignRow, row.marks.campaign);
  }
  const { unit, item, task } = found;
  if (!item) return unitState(unit, row.course, row.marks.course);
  if (!task) return itemState(unit, item, row.course, row.marks.course);
  const itemEarned = itemState(unit, item, row.course, row.marks.course);
  return taskState(unit, item, task.id, row.course, row.marks.course, itemEarned);
}

/** What the teacher calls the thing: "Hello, World › Printing › Say hello", "Leylines Awaken › The cabin". */
export function markTargetLabel(
  target: MarkTarget,
  units: readonly ProgressUnit[],
  modules: readonly CampaignModuleOutline[],
): string | null {
  const found = find(target, units, modules);
  if (!found) return null;
  if (found.area === "campaign") {
    const { module, lessonIndex } = found;
    return lessonIndex === undefined ? module.title : `${module.title} › ${module.lessons[lessonIndex].title}`;
  }
  const names = [found.unit.title];
  if (found.item) names.push(itemLabel(found.item));
  if (found.task) names.push(taskLabel(found.task, found.task.index));
  return names.join(" › ");
}

/* ------------------------------------------------------------------------------------------------ */
/* Bulk marking                                                                                      */
/* ------------------------------------------------------------------------------------------------ */

export type BulkPlan = {
  target: MarkTarget;
  label: string;
  /** The students it gets written for. */
  entries: MarkEntry[];
  /** Picked students who already have it: they did it, or a mark already counts it. */
  had: number;
};

/** Who a bulk mark is for: everyone picked who doesn't have it yet. Null when the key names nothing. */
export function planBulkMark(
  target: MarkTarget,
  rows: readonly ReportRow[],
  units: readonly ProgressUnit[],
  modules: readonly CampaignModuleOutline[],
): BulkPlan | null {
  const label = markTargetLabel(target, units, modules);
  if (label === null) return null;
  const entries: MarkEntry[] = [];
  let had = 0;
  for (const row of rows) {
    if (markState(target, row, units, modules)?.kind === "open") entries.push({ uid: row.uid, ...target });
    else had += 1;
  }
  return { target, label, entries, had };
}

function students(count: number): string {
  return `${count} ${count === 1 ? "student" : "students"}`;
}

/** The line the teacher confirms: "Mark Hello, World › Printing complete for 26 students? 4 already have it." */
export function bulkConfirmText(plan: BulkPlan): string {
  const had = plan.had === 0 ? "" : ` ${plan.had} already ${plan.had === 1 ? "has" : "have"} it and will be skipped.`;
  return `Mark ${plan.label} complete for ${students(plan.entries.length)}?${had}`;
}

/** After the write: "Marked for 26 students. 4 already had it." */
export function bulkDoneText(marked: number, had: number): string {
  if (marked === 0) return had === 1 ? "That student already has it." : `All ${had} students already have it.`;
  const already = had === 0 ? "" : ` ${had} already had it.`;
  return `Marked for ${students(marked)}.${already}`;
}

/** "Marked by Ms. Ortiz · Dec 2": the teacher's name (or email) and the day. */
export function markedByText(mark: TeacherMark, locales?: Intl.LocalesArgument): string {
  const date = new Date(mark.at);
  const day = Number.isNaN(date.getTime())
    ? mark.at
    : date.toLocaleDateString(locales, { month: "short", day: "numeric" });
  return `Marked by ${mark.byName || mark.by} · ${day}`;
}

/* ------------------------------------------------------------------------------------------------ */
/* The bulk panel's three menus                                                                      */
/* ------------------------------------------------------------------------------------------------ */

export type Choice = { value: string; label: string };

/** The first menu: a unit ("course:<unit>") or a campaign module ("campaign:<module>"). */
export function bulkWhatChoices(
  units: readonly ProgressUnit[],
  modules: readonly CampaignModuleOutline[],
): { course: Choice[]; campaign: Choice[] } {
  return {
    course: units.map((unit) => ({ value: `course:${unit.id}`, label: unit.title })),
    campaign: modules
      .filter((module) => module.lessons.length > 0)
      .map((module) => ({ value: `campaign:${module.id}`, label: module.title })),
  };
}

function splitWhat(what: string): { area: MarkArea; id: string } | null {
  const at = what.indexOf(":");
  const area = what.slice(0, at);
  if (at < 0 || (area !== "course" && area !== "campaign")) return null;
  return { area, id: what.slice(at + 1) };
}

/** The second menu: the whole unit or one item, or the whole module or one lesson. The whole thing is "". */
export function bulkPartChoices(
  what: string,
  units: readonly ProgressUnit[],
  modules: readonly CampaignModuleOutline[],
): Choice[] {
  const picked = splitWhat(what);
  if (!picked) return [];
  if (picked.area === "campaign") {
    const module = modules.find((entry) => entry.id === picked.id);
    if (!module) return [];
    return [
      { value: "", label: "Whole module" },
      ...module.lessons.map((lesson) => ({ value: lesson.id, label: lesson.title })),
    ];
  }
  const unit = units.find((entry) => entry.id === picked.id);
  if (!unit) return [];
  return [
    { value: "", label: "Whole unit" },
    ...markableItems(unit).map((item) => ({
      value: item.id,
      label: `${itemLabel(item)}${item.optional ? " (optional)" : ""}`,
    })),
  ];
}

/** The third menu, for a lesson only: the whole item or one of its tasks. Empty for anything else. */
export function bulkTaskChoices(what: string, part: string, units: readonly ProgressUnit[]): Choice[] {
  const picked = splitWhat(what);
  if (!picked || picked.area !== "course" || part === "") return [];
  const item = units.find((unit) => unit.id === picked.id)?.items.find((entry) => entry.id === part);
  const tasks = item ? markableTasks(item) : [];
  if (tasks.length === 0) return [];
  return [
    { value: "", label: "Whole item" },
    ...tasks.map((exercise, index) => ({ value: exercise.id, label: taskLabel(exercise, index) })),
  ];
}

/** The thing the three menus pick, or null before the first one is chosen. */
export function bulkTarget(what: string, part: string, task: string): MarkTarget | null {
  const picked = splitWhat(what);
  if (!picked || picked.id === "") return null;
  if (part === "") return { area: picked.area, key: picked.id };
  if (picked.area === "campaign" || task === "") return { area: picked.area, key: `${picked.id}/${part}` };
  return { area: "course", key: markPath(picked.id, part, task) };
}
