import { describe, expect, it } from "vitest";
import { emptyExercise, emptyProgress, type ProgressUnit } from "../course/progress";
import type { AdjustmentsDoc, ProgressDoc } from "./client";
import {
  campaignCell,
  campaignCellText,
  reportCsv,
  reportRows,
  studentMarks,
  unitCellText,
  type ModuleOutline,
} from "./report";

const units: ProgressUnit[] = [
  {
    id: "hello-world",
    order: 1,
    title: "Hello, World",
    published: true,
    items: [
      { id: "print", kind: "lesson", optional: false, exercises: [{ id: "a" }] },
      { id: "quotes", kind: "lesson", optional: false, exercises: [{ id: "a" }] },
    ],
  },
];

const modules: ModuleOutline[] = [
  {
    id: "emberkeep",
    title: "First Words",
    lessons: [
      { id: "l1", title: "The cabin door", beats: ["a", "b", "c", "d"] },
      { id: "l2", title: "Mar'tu", beats: ["e", "f", "g", "h", "i", "j"] },
    ],
  },
];

describe("campaignCell", () => {
  it("names where the student is", () => {
    expect(campaignCell(modules[0], null).label).toBe("Not started");
    const row = { lessonId: "l2", beatId: "b", status: "in_progress" as const, latestCode: "", updatedAt: "" };
    expect(campaignCell(modules[0], row)).toMatchObject({ label: "Lesson 2 of 2 · Mar'tu", state: "started" });
    expect(campaignCell(modules[0], { ...row, status: "completed" })).toMatchObject({ label: "Done", state: "done" });
    expect(campaignCell(modules[0], { ...row, lessonId: "l1", status: "completed" }).label).toBe("Lesson 1 of 2 done");
  });
});

describe("reportRows and reportCsv", () => {
  it("counts each unit and keeps spreadsheets safe", () => {
    const course = emptyProgress();
    course.exercises["hello-world/print/a"] = { ...emptyExercise(), done: true };
    const docs: ProgressDoc[] = [
      {
        uid: "2",
        displayName: "=Zed",
        email: "zed@school.org",
        classroomId: "c",
        classroomName: "Tech 3, 4th",
        joinCode: "EMBER4",
        course: JSON.stringify(course),
      },
      { uid: "1", displayName: "Ava", email: "ava@school.org", classroomId: "", classroomName: "", joinCode: "" },
      { uid: "3", displayName: "", email: "kai@school.org", classroomId: "", classroomName: "", joinCode: "" },
    ];
    const rows = reportRows(docs, units, modules);
    expect(rows).toHaveLength(3);
    const zed = rows.find((row) => row.uid === "2")!;
    expect(zed.units["hello-world"]).toMatchObject({ done: 1, total: 2 });
    expect(zed.account).toBe("zed@school.org");
    expect(rows.find((row) => row.uid === "1")!.className).toBe("Not in a class");
    // A Google account with no name shows its email instead.
    expect(rows.find((row) => row.uid === "3")).toMatchObject({ name: "kai@school.org", account: "kai@school.org" });
    const csv = reportCsv(rows, units, modules);
    expect(csv.split("\n")[0]).toBe('Student,Account,Class,Last active,"Hello, World (items done)",First Words');
    expect(csv).toContain("'=Zed");
    expect(csv).toContain('"Tech 3, 4th"');
    expect(csv).toContain("1/2");
  });
});

const mark = { at: "2026-12-02T15:00:00.000Z", by: "carter.weska@school.org", byName: "Mr. Weska" };

function marksFor(uid: string, extra: Partial<AdjustmentsDoc>): AdjustmentsDoc {
  return { uid, updatedAt: mark.at, updatedBy: mark.by, ...extra };
}

describe("campaign cells with teacher marks", () => {
  const row = { lessonId: "l1", beatId: "b", status: "in_progress" as const, latestCode: "print(1)", updatedAt: "t" };

  it("stands on the end of the furthest marked lesson, and says so", () => {
    const cell = campaignCell(modules[0], row, { "emberkeep/l1": mark });
    expect(cell).toMatchObject({ label: "Lesson 1 of 2 done", state: "started", marked: true });
    // The student's own row stays, for their latest code.
    expect(cell.row).toBe(row);
    expect(campaignCellText(cell)).toBe("Lesson 1 of 2 done (marked)");
    const whole = campaignCell(modules[0], null, { emberkeep: mark });
    expect(whole).toMatchObject({ label: "Done", state: "done", marked: true, row: null });
    expect(campaignCellText(whole)).toBe("Done (marked)");
  });

  it("keeps the student's own place when they are past the mark, and ignores other modules' marks", () => {
    const ahead = { ...row, lessonId: "l2", beatId: "f" };
    const cell = campaignCell(modules[0], ahead, { "emberkeep/l1": mark, "other/l9": mark });
    expect(cell).toMatchObject({ label: "Lesson 2 of 2 · Mar'tu", marked: false });
    expect(campaignCellText(cell)).toBe("Lesson 2 of 2 · Mar'tu");
    expect(campaignCell(modules[0], null, { other: mark })).toMatchObject({ label: "Not started", marked: false });
    // A mark on a lesson that isn't published is ignored.
    expect(campaignCell(modules[0], null, { "emberkeep/hidden": mark }).marked).toBe(false);
  });
});

describe("the report with teacher marks", () => {
  const course = emptyProgress();
  course.exercises["hello-world/print/a"] = { ...emptyExercise(), done: true };
  const docs: ProgressDoc[] = [
    {
      uid: "ava",
      displayName: "Ava",
      email: "ava@school.org",
      classroomId: "c",
      classroomName: "Tech",
      joinCode: "EMBER4",
      course: JSON.stringify(course),
      campaign: { emberkeep: { lessonId: "l1", beatId: "c", status: "in_progress", latestCode: "", updatedAt: "t" } },
    },
    { uid: "ben", displayName: "Ben", email: "ben@school.org", classroomId: "c", classroomName: "Tech", joinCode: "EMBER4" },
  ];

  it("counts marked items as done and says how many, in the table and the CSV", () => {
    const adjustments = {
      ava: marksFor("ava", { course: { "hello-world/quotes": mark }, campaign: { emberkeep: mark } }),
      ben: marksFor("ben", { course: { "hello-world": mark } }),
    };
    const rows = reportRows(docs, units, modules, adjustments);
    const [ava, ben] = rows;
    expect(ava.units["hello-world"]).toMatchObject({ done: 2, total: 2, marked: 1, complete: true });
    expect(unitCellText(ava.units["hello-world"])).toBe("2/2 (1 marked)");
    expect(ava.campaign.emberkeep).toMatchObject({ label: "Done", marked: true });
    expect(ben.units["hello-world"]).toMatchObject({ done: 2, marked: 2 });
    expect(ben.marks.course).toEqual({ "hello-world": mark });
    const csv = reportCsv(rows, units, modules).split("\n");
    // The header is the same with or without marks.
    expect(csv[0]).toBe('Student,Account,Class,Last active,"Hello, World (items done)",First Words');
    expect(csv[1]).toBe("Ava,ava@school.org,Tech,,2/2 (1 marked),Done (marked)");
    expect(csv[2]).toBe("Ben,ben@school.org,Tech,,2/2 (2 marked),Not started");
  });

  it("shows only the students' own work without marks, and never counts a mark as their progress", () => {
    const rows = reportRows(docs, units, modules);
    expect(rows[0].units["hello-world"]).toMatchObject({ done: 1, marked: 0 });
    expect(unitCellText(rows[0].units["hello-world"])).toBe("1/2");
    expect(rows[0].campaign.emberkeep).toMatchObject({ label: "Lesson 1 of 2 · The cabin door", marked: false });
    const marked = reportRows(docs, units, modules, { ava: marksFor("ava", { course: { "hello-world": mark } }) });
    expect(marked[0].course.exercises["hello-world/quotes/a"]).toBeUndefined();
    expect(marked[0].course).toBe(rows[0].course);
  });

  it("says Tested out for a tested-out unit, whatever is marked", () => {
    const testedOut = emptyProgress();
    testedOut.testedOut["hello-world"] = true;
    const doc = { ...docs[1], course: JSON.stringify(testedOut) };
    const [row] = reportRows([doc], units, modules, { ben: marksFor("ben", { course: { "hello-world/print": mark } }) });
    expect(unitCellText(row.units["hello-world"])).toBe("Tested out");
    expect(reportCsv([row], units, modules).split("\n")[1]).toContain(",tested out,");
  });

  it("drops what isn't a mark from a marks document", () => {
    const messy = { uid: "x", updatedAt: "t", updatedBy: "t", course: { "Not A Path": mark, "hello-world": { at: 1 } } };
    expect(studentMarks(messy as unknown as AdjustmentsDoc).course).toEqual({});
    expect(studentMarks(undefined).campaign).toEqual({});
  });
});
