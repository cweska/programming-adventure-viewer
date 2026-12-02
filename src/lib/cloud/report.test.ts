import { describe, expect, it } from "vitest";
import { emptyExercise, emptyProgress, type ProgressUnit } from "../course/progress";
import type { ProgressDoc } from "./client";
import { campaignCell, reportCsv, reportRows, type ModuleOutline } from "./report";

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
      { id: "l1", title: "The cabin door", parts: 4 },
      { id: "l2", title: "Mar'tu", parts: 6 },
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
