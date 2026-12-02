/**
 * The teacher's table, worked out from the students' class documents and the teachers' marks. Pure, so it is tested
 * without Firebase.
 *
 * Marks raise what a cell shows, never what the student did: a unit cell counts marked items as done and says how
 * many ("5/10 (2 marked)"), and a campaign cell stands on the end of the furthest marked lesson ("Done (marked)").
 */
import type { CourseProgress } from "../course/contracts";
import { NO_MARKS, normalizeCampaignMarks, normalizeMarks, type CampaignMarks, type CourseMarks } from "../course/marks";
import { parseProgress, unitProgress, type ProgressUnit, type UnitProgress } from "../course/progress";
import {
  markedLessons,
  outlineLessons,
  teacherFloor,
  withTeacherFloor,
  type CampaignModuleOutline,
  type CampaignPosition,
} from "../lesson/position";
import type { AdjustmentsDoc, CampaignRow, ProgressDoc } from "./client";

/** A campaign module as the Teacher view gets it (campaignOutline): published lessons, with their part ids. */
export type ModuleOutline = CampaignModuleOutline;

export type CampaignCell = {
  label: string;
  state: "none" | "started" | "done";
  /** The student's own class row: their place and latest code, whatever the marks say. */
  row: CampaignRow | null;
  /** The marks put the student further on than their own row, so the label is the marks' place. */
  marked: boolean;
};

/** One student's marks, cleaned (course/marks.ts). */
export type StudentMarks = { course: CourseMarks; campaign: CampaignMarks };

export const NO_STUDENT_MARKS: StudentMarks = Object.freeze({ course: NO_MARKS, campaign: NO_MARKS });

export type ReportRow = {
  uid: string;
  name: string;
  account: string;
  className: string;
  lastActive: string;
  units: Record<string, UnitProgress>;
  campaign: Record<string, CampaignCell>;
  /** The student's own Intro to Python progress (read it, never change it: rows share it). */
  course: CourseProgress;
  marks: StudentMarks;
  doc: ProgressDoc;
};

/** A student's marks document, cleaned: the rules can't check each entry, so nothing in it is trusted as it is. */
export function studentMarks(doc: AdjustmentsDoc | null | undefined): StudentMarks {
  if (!doc) return NO_STUDENT_MARKS;
  const course = normalizeMarks(doc.course);
  const campaign = normalizeCampaignMarks(doc.campaign);
  return course === NO_MARKS && campaign === NO_MARKS ? NO_STUDENT_MARKS : { course, campaign };
}

function placeLabel(module: ModuleOutline, place: CampaignPosition | null): Pick<CampaignCell, "label" | "state"> {
  if (!place) return { label: "Not started", state: "none" };
  const lessonIndex = module.lessons.findIndex((lesson) => lesson.id === place.lessonId);
  const last = lessonIndex === module.lessons.length - 1;
  if (place.status === "completed" && last) return { label: "Done", state: "done" };
  if (lessonIndex < 0) return { label: place.status === "completed" ? "Done" : "Started", state: "started" };
  const lesson = module.lessons[lessonIndex];
  if (place.status === "completed") {
    return { label: `Lesson ${lessonIndex + 1} of ${module.lessons.length} done`, state: "started" };
  }
  return { label: `Lesson ${lessonIndex + 1} of ${module.lessons.length} · ${lesson.title}`, state: "started" };
}

/** Where a student is in one module: their own row, or the end of the furthest lesson a teacher marked, if further. */
export function campaignCell(
  module: ModuleOutline,
  row: CampaignRow | null | undefined,
  marks: CampaignMarks = NO_MARKS,
): CampaignCell {
  const lessons = outlineLessons(module);
  const { lessonIds, moduleMarked } = markedLessons(module.id, marks);
  const own = row ?? null;
  // withTeacherFloor gives back the row itself unless the marks moved it.
  const place = withTeacherFloor(own, teacherFloor(lessons, lessonIds, moduleMarked), lessons);
  return { ...placeLabel(module, place), row: own, marked: place !== own };
}

// The course text is parsed once per document: marking only changes the marks, so the rows are worked out again
// with the same documents.
const parsedCourses = new WeakMap<ProgressDoc, CourseProgress>();

function courseOf(doc: ProgressDoc): CourseProgress {
  let course = parsedCourses.get(doc);
  if (!course) {
    course = parseProgress(doc.course ?? null);
    parsedCourses.set(doc, course);
  }
  return course;
}

/** One row per student, sorted by name. `adjustments` holds the marks documents by student uid. */
export function reportRows(
  docs: readonly ProgressDoc[],
  units: readonly ProgressUnit[],
  modules: readonly ModuleOutline[],
  adjustments: Readonly<Record<string, AdjustmentsDoc>> = {},
): ReportRow[] {
  const rows = docs.map((doc) => {
    const course = courseOf(doc);
    const marks = studentMarks(adjustments[doc.uid]);
    const unitCells: Record<string, UnitProgress> = {};
    for (const unit of units) unitCells[unit.id] = unitProgress(unit, course, marks.course);
    const campaign: Record<string, CampaignCell> = {};
    for (const module of modules) campaign[module.id] = campaignCell(module, doc.campaign?.[module.id], marks.campaign);
    return {
      uid: doc.uid,
      name: doc.displayName || doc.email,
      account: doc.email,
      className: doc.classroomName || "Not in a class",
      lastActive: doc.lastActiveAt ?? "",
      units: unitCells,
      campaign,
      course,
      marks,
      doc,
    };
  });
  return rows.sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
}

/** A unit cell: "Tested out", "5/10", or "5/10 (2 marked)" when a teacher marked some of those items. */
export function unitCellText(cell: UnitProgress): string {
  if (cell.testedOut) return "Tested out";
  const count = `${cell.done}/${cell.total}`;
  return cell.marked > 0 ? `${count} (${cell.marked} marked)` : count;
}

/** A campaign cell: its label, with "(marked)" when the place comes from a teacher's mark ("Done (marked)"). */
export function campaignCellText(cell: CampaignCell): string {
  return cell.marked ? `${cell.label} (marked)` : cell.label;
}

function csvCell(value: string | number): string {
  const text = String(value);
  // A leading =, +, - or @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function reportCsv(rows: readonly ReportRow[], units: readonly ProgressUnit[], modules: readonly ModuleOutline[]): string {
  const header = [
    "Student",
    "Account",
    "Class",
    "Last active",
    ...units.map((unit) => `${unit.title} (items done)`),
    ...modules.map((module) => module.title),
  ];
  const lines = rows.map((row) => [
    row.name,
    row.account,
    row.className,
    row.lastActive,
    ...units.map((unit) => {
      const cell = row.units[unit.id];
      return cell.testedOut ? "tested out" : unitCellText(cell);
    }),
    ...modules.map((module) => campaignCellText(row.campaign[module.id])),
  ]);
  return [header, ...lines].map((line) => line.map(csvCell).join(",")).join("\n");
}
