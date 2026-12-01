/**
 * The teacher's table, worked out from the students' class documents. Pure, so it is tested without Firebase.
 */
import { parseProgress, unitProgress, type ProgressUnit, type UnitProgress } from "../course/progress";
import type { CampaignRow, ProgressDoc } from "./client";
import { usernameOf } from "./client";

export type ModuleOutline = {
  id: string;
  title: string;
  lessons: { id: string; title: string; parts: number }[];
};

export type CampaignCell = { label: string; state: "none" | "started" | "done"; row: CampaignRow | null };

export type ReportRow = {
  uid: string;
  name: string;
  account: string;
  className: string;
  lastActive: string;
  units: Record<string, UnitProgress>;
  campaign: Record<string, CampaignCell>;
  doc: ProgressDoc;
};

export function campaignCell(module: ModuleOutline, row: CampaignRow | null | undefined): CampaignCell {
  if (!row) return { label: "Not started", state: "none", row: null };
  const lessonIndex = module.lessons.findIndex((lesson) => lesson.id === row.lessonId);
  const last = lessonIndex === module.lessons.length - 1;
  if (row.status === "completed" && last) return { label: "Done", state: "done", row };
  if (lessonIndex < 0) return { label: row.status === "completed" ? "Done" : "Started", state: "started", row };
  const lesson = module.lessons[lessonIndex];
  if (row.status === "completed") {
    return { label: `Lesson ${lessonIndex + 1} of ${module.lessons.length} done`, state: "started", row };
  }
  return { label: `Lesson ${lessonIndex + 1} of ${module.lessons.length} · ${lesson.title}`, state: "started", row };
}

export function reportRows(docs: readonly ProgressDoc[], units: readonly ProgressUnit[], modules: readonly ModuleOutline[]): ReportRow[] {
  const rows = docs.map((doc) => {
    const course = parseProgress(doc.course ?? null);
    const unitCells: Record<string, UnitProgress> = {};
    for (const unit of units) unitCells[unit.id] = unitProgress(unit, course);
    const campaign: Record<string, CampaignCell> = {};
    for (const module of modules) campaign[module.id] = campaignCell(module, doc.campaign?.[module.id]);
    const username = usernameOf(doc.email ?? "");
    return {
      uid: doc.uid,
      name: doc.displayName || username || doc.email,
      account: username ? `username: ${username}` : doc.email,
      className: doc.classroomName || "Not in a class",
      lastActive: doc.lastActiveAt ?? "",
      units: unitCells,
      campaign,
      doc,
    };
  });
  return rows.sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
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
      return cell.testedOut ? "tested out" : `${cell.done}/${cell.total}`;
    }),
    ...modules.map((module) => row.campaign[module.id].label),
  ]);
  return [header, ...lines].map((line) => line.map(csvCell).join(",")).join("\n");
}
