import { describe, expect, it } from "vitest";
import type { CourseProgress } from "../course/contracts";
import { NO_MARKS, type CourseMarks } from "../course/marks";
import { emptyExercise, emptyProgress, type ProgressUnit } from "../course/progress";
import type { CampaignModuleOutline } from "../lesson/position";
import type { AdjustmentsDoc, CampaignRow, ProgressDoc } from "./client";
import {
  bulkConfirmText,
  bulkDoneText,
  bulkPartChoices,
  bulkTarget,
  bulkTaskChoices,
  bulkWhatChoices,
  campaignTree,
  courseTree,
  markState,
  markTargetLabel,
  markTree,
  markedByText,
  planBulkMark,
  taskLabel,
  type MarkNode,
} from "./mark-tree";
import { reportRows, type ReportRow } from "./report";

const mark = { at: "2026-12-02T15:00:00.000Z", by: "carter.weska@school.org", byName: "Mr. Weska" };

const units: ProgressUnit[] = [
  {
    id: "hello",
    order: 1,
    title: "Hello, World",
    published: true,
    items: [
      {
        id: "print",
        kind: "lesson",
        optional: false,
        title: "Printing",
        exercises: [{ id: "a", title: "Say hello" }, { id: "b" }],
      },
      { id: "quiz", kind: "quiz", optional: false, title: "Quick quiz", questionCount: 2 },
      { id: "extra", kind: "lesson", optional: true, title: "Extra practice", exercises: [{ id: "a", title: "More" }] },
      { id: "check", kind: "testout", optional: true, title: "Quick Check", exercises: [{ id: "t" }], questionsToPass: 1 },
      { id: "check-questions", kind: "quiz", optional: true, title: "Quick Check questions", questionCount: 2 },
    ],
  },
];

const modules: CampaignModuleOutline[] = [
  {
    id: "keep",
    title: "First Words",
    lessons: [
      { id: "l1", title: "The cabin door", beats: ["a", "b"] },
      { id: "l2", title: "Mar'tu", beats: ["c", "d", "e"] },
      { id: "l3", title: "The road", beats: ["f", "g"] },
    ],
  },
  { id: "empty", title: "Coming soon", lessons: [] },
];

function progress(edit: (course: CourseProgress) => void = () => undefined): CourseProgress {
  const course = emptyProgress();
  edit(course);
  return course;
}

/** A student who finished the first task of Printing and nothing else. */
const started = progress((course) => {
  course.exercises["hello/print/a"] = { ...emptyExercise(), done: true };
});

/** Each node as "key: kind text", to read a tree at a glance. */
function flat(nodes: readonly MarkNode[]): string[] {
  return nodes.flatMap((node) => {
    const state = node.state.kind === "marked" ? `marked by ${node.state.mark.by}` : `${node.state.kind} ${node.state.text}`;
    return [`${node.target.key}: ${state}`, ...flat(node.children)];
  });
}

describe("courseTree", () => {
  it("lists units, items and each lesson's tasks, with what the student did themselves", () => {
    const tree = courseTree(units, started, NO_MARKS);
    expect(flat(tree)).toEqual([
      "hello: open 0 of 2 done",
      "hello/print: open 1 of 2 tasks done",
      "hello/print/a: earned Done",
      "hello/print/b: open Not done yet",
      "hello/quiz: open Not started",
      "hello/extra: open Not started",
      "hello/extra/a: open Not done yet",
    ]);
    expect(tree[0]).toMatchObject({ level: "unit", label: "Hello, World" });
    expect(tree[0].children[0].children.map((task) => task.label)).toEqual(["Say hello", "Task 2"]);
    expect(tree[0].children[2]).toMatchObject({ label: "Extra practice", optional: true });
    // The Quick Check and its questions aren't listed: a mark can't pass them for the student.
    expect(flat(tree).some((line) => line.startsWith("hello/check"))).toBe(false);
  });

  it("shows a task mark on the task, and the lesson done through it", () => {
    const tree = courseTree(units, started, { "hello/print/b": mark });
    expect(flat(tree).slice(0, 4)).toEqual([
      "hello: open 1 of 2 done (1 marked)",
      "hello/print: covered Done (tasks marked)",
      "hello/print/a: earned Done",
      "hello/print/b: marked by carter.weska@school.org",
    ]);
  });

  it("covers every core item and its tasks with a unit mark, but not optional items", () => {
    const tree = courseTree(units, started, { hello: mark });
    expect(flat(tree)).toEqual([
      "hello: marked by carter.weska@school.org",
      "hello/print: covered Marked with the whole unit",
      "hello/print/a: earned Done",
      "hello/print/b: covered Marked with the whole unit",
      "hello/quiz: covered Marked with the whole unit",
      "hello/extra: open Not started",
      "hello/extra/a: open Not done yet",
    ]);
  });

  it("covers a lesson's tasks with the item's mark", () => {
    const marks: CourseMarks = { "hello/print": mark };
    const lines = flat(courseTree(units, started, marks));
    expect(lines).toContain("hello/print: marked by carter.weska@school.org");
    expect(lines).toContain("hello/print/b: covered Marked with the whole item");
    expect(lines[0]).toBe("hello: open 1 of 2 done (1 marked)");
  });

  it("lists a required form and covers its questions with its mark, but leaves the optional forms out", () => {
    const ready: ProgressUnit = {
      id: "ready",
      order: 10,
      title: "Readiness Check",
      published: true,
      items: [
        { id: "part-a-questions", kind: "quiz", optional: false, title: "Part 1 A questions", questionCount: 2 },
        { id: "part-a", kind: "testout", optional: false, title: "Part 1 A", exercises: [{ id: "t" }] },
        { id: "part-b-questions", kind: "quiz", optional: true, title: "Part 1 B questions", questionCount: 2 },
        { id: "part-b", kind: "testout", optional: true, title: "Part 1 B", exercises: [{ id: "t" }] },
      ],
    };
    const lines = flat(courseTree([ready], emptyProgress(), { "ready/part-a": mark, "ready/part-b": mark }));
    expect(lines).toEqual([
      "ready: covered Done (2 marked)",
      "ready/part-a-questions: covered Marked with its form",
      "ready/part-a: marked by carter.weska@school.org",
    ]);
    expect(bulkPartChoices("course:ready", [ready], modules).map((choice) => choice.value)).toEqual([
      "",
      "part-a-questions",
      "part-a",
    ]);
    const doc: ProgressDoc = {
      uid: "ava",
      displayName: "Ava",
      email: "ava@school.org",
      classroomId: "",
      classroomName: "",
      joinCode: "",
    };
    const [row] = reportRows([doc], [ready], modules);
    expect(markState({ area: "course", key: "ready/part-b" }, row, [ready], modules)).toBeNull();
    expect(markState({ area: "course", key: "ready/part-a" }, row, [ready], modules)?.kind).toBe("open");
  });

  it("says Done for work the student earned, even where a mark is left over", () => {
    const done = progress((course) => {
      course.exercises["hello/print/a"] = { ...emptyExercise(), done: true };
      course.exercises["hello/print/b"] = { ...emptyExercise(), done: true };
      course.quizzes["hello/quiz"] = { attempts: 1, best: 50 };
    });
    const lines = flat(courseTree(units, done, { hello: mark, "hello/quiz": mark }));
    expect(lines.slice(0, 5)).toEqual([
      "hello: earned Done",
      "hello/print: earned Done",
      "hello/print/a: earned Done",
      "hello/print/b: earned Done",
      "hello/quiz: earned Done",
    ]);
  });

  it("says Tested out for a unit the student tested out of, down to each core lesson's tasks", () => {
    const testedOut = progress((course) => {
      course.testedOut.hello = true;
    });
    const lines = flat(courseTree(units, testedOut, { "hello/print/b": mark }));
    expect(lines.slice(0, 4)).toEqual([
      "hello: earned Tested out",
      "hello/print: earned Tested out",
      "hello/print/a: earned Tested out",
      "hello/print/b: earned Tested out",
    ]);
    // An optional lesson isn't part of the test-out.
    expect(lines).toContain("hello/extra: open Not started");
  });
});

describe("campaignTree", () => {
  const row: CampaignRow = { lessonId: "l2", beatId: "d", status: "in_progress", latestCode: "", updatedAt: "t" };

  it("lists each module with lessons, and where the student got to", () => {
    expect(flat(campaignTree(modules, { keep: row }, NO_MARKS))).toEqual([
      "keep: open Lesson 2 of 3 · Mar'tu",
      "keep/l1: earned Done",
      "keep/l2: open In progress · part 2 of 3",
      "keep/l3: open Not started",
    ]);
    expect(flat(campaignTree(modules, undefined, NO_MARKS))[0]).toBe("keep: open Not started");
  });

  it("counts a marked lesson's earlier lessons as done, and a module mark as every lesson", () => {
    expect(flat(campaignTree(modules, { keep: row }, { "keep/l3": mark }))).toEqual([
      "keep: covered Done (last lesson marked)",
      "keep/l1: earned Done",
      "keep/l2: covered Marked with a later lesson",
      "keep/l3: marked by carter.weska@school.org",
    ]);
    expect(flat(campaignTree(modules, undefined, { "keep/l2": mark }))[0]).toBe("keep: open Lesson 2 of 3 done (marked)");
    expect(flat(campaignTree(modules, { keep: row }, { keep: mark }))).toEqual([
      "keep: marked by carter.weska@school.org",
      "keep/l1: earned Done",
      "keep/l2: covered Marked with the whole module",
      "keep/l3: covered Marked with the whole module",
    ]);
  });

  it("says Done for a module the student finished, and for a lesson they finished in place", () => {
    const finished = { ...row, lessonId: "l3", beatId: "g", status: "completed" as const };
    expect(flat(campaignTree(modules, { keep: finished }, NO_MARKS))).toEqual([
      "keep: earned Done",
      "keep/l1: earned Done",
      "keep/l2: earned Done",
      "keep/l3: earned Done",
    ]);
    const lessonDone = { ...row, beatId: "e", status: "completed" as const };
    expect(flat(campaignTree(modules, { keep: lessonDone }, NO_MARKS))[2]).toBe("keep/l2: earned Done");
  });

  it("keeps a mark and its Undo once the mark moved the student's own row past it", () => {
    // Ava was in lesson 1 when lesson 2 was marked; the Player opened lesson 3 and she went on there.
    const inL3: CampaignRow = { lessonId: "l3", beatId: "f", status: "in_progress", latestCode: "", updatedAt: "t" };
    expect(flat(campaignTree(modules, { keep: inL3 }, { "keep/l2": mark }))).toEqual([
      "keep: open Lesson 3 of 3 · The road",
      "keep/l1: earned Done",
      "keep/l2: marked by carter.weska@school.org",
      "keep/l3: open In progress · part 1 of 2",
    ]);
    // A module mark opened the end of the last lesson, and she passed it.
    const finished = { ...inL3, beatId: "g", status: "completed" as const };
    expect(flat(campaignTree(modules, { keep: finished }, { keep: mark }))).toEqual([
      "keep: marked by carter.weska@school.org",
      "keep/l1: earned Done",
      "keep/l2: earned Done",
      "keep/l3: earned Done",
    ]);
    // So a bulk mark still skips her: she has it either way.
    const doc: ProgressDoc = {
      uid: "ava",
      displayName: "Ava",
      email: "ava@school.org",
      classroomId: "",
      classroomName: "",
      joinCode: "",
      campaign: { keep: inL3 },
    };
    const adjustments = { ava: { uid: "ava", campaign: { "keep/l2": mark }, updatedAt: mark.at, updatedBy: mark.by } };
    const rows = reportRows([doc], units, modules, adjustments);
    expect(markState({ area: "campaign", key: "keep/l2" }, rows[0], units, modules)).toEqual({ kind: "marked", mark });
    expect(planBulkMark({ area: "campaign", key: "keep/l2" }, rows, units, modules)).toMatchObject({ entries: [], had: 1 });
  });
});

describe("one student's tree, from the report", () => {
  it("reads the student's own work and their marks", () => {
    const doc: ProgressDoc = {
      uid: "ava",
      displayName: "Ava",
      email: "ava@school.org",
      classroomId: "",
      classroomName: "",
      joinCode: "",
      course: JSON.stringify(started),
    };
    const adjustments = { ava: { uid: "ava", campaign: { keep: mark }, updatedAt: mark.at, updatedBy: mark.by } };
    const [row] = reportRows([doc], units, modules, adjustments);
    const tree = markTree(row, units, modules);
    expect(flat(tree.course)[2]).toBe("hello/print/a: earned Done");
    expect(flat(tree.campaign)[0]).toBe("keep: marked by carter.weska@school.org");
  });
});

describe("bulk marking", () => {
  function student(uid: string, course: CourseProgress, campaign?: CampaignRow): ProgressDoc {
    return {
      uid,
      displayName: uid,
      email: `${uid}@school.org`,
      classroomId: "c",
      classroomName: "Tech",
      joinCode: "EMBER4",
      course: JSON.stringify(course),
      ...(campaign ? { campaign: { keep: campaign } } : {}),
    };
  }
  const tookQuiz = progress((course) => {
    course.quizzes["hello/quiz"] = { attempts: 1, best: 100 };
  });
  const atL3: CampaignRow = { lessonId: "l3", beatId: "f", status: "in_progress", latestCode: "", updatedAt: "t" };
  const docs = [student("ava", tookQuiz, atL3), student("ben", started), student("cal", started), student("dee", started)];
  const adjustments: Record<string, AdjustmentsDoc> = {
    ben: { uid: "ben", course: { "hello/quiz": mark }, updatedAt: mark.at, updatedBy: mark.by },
    dee: { uid: "dee", course: { hello: mark }, campaign: { keep: mark }, updatedAt: mark.at, updatedBy: mark.by },
  };
  const rows = reportRows(docs, units, modules, adjustments);

  it("marks only students who don't have it yet: not ones who did it, or have it marked or covered", () => {
    const plan = planBulkMark({ area: "course", key: "hello/quiz" }, rows, units, modules);
    expect(plan).toEqual({
      target: { area: "course", key: "hello/quiz" },
      label: "Hello, World › Quick quiz",
      entries: [{ uid: "cal", area: "course", key: "hello/quiz" }],
      had: 3,
    });
    expect(bulkConfirmText(plan!)).toBe(
      "Mark Hello, World › Quick quiz complete for 1 student? 3 already have it and will be skipped.",
    );
  });

  it("works the same for campaign lessons", () => {
    const plan = planBulkMark({ area: "campaign", key: "keep/l2" }, rows, units, modules);
    // Ava is in lesson 3, so she finished lesson 2; Dee's module is marked.
    expect(plan?.entries.map((entry) => entry.uid)).toEqual(["ben", "cal"]);
    expect(plan).toMatchObject({ label: "First Words › Mar'tu", had: 2 });
    expect(bulkConfirmText(plan!)).toBe(
      "Mark First Words › Mar'tu complete for 2 students? 2 already have it and will be skipped.",
    );
  });

  it("plans nothing for a key that names nothing in the outline", () => {
    expect(planBulkMark({ area: "course", key: "gone" }, rows, units, modules)).toBeNull();
    expect(planBulkMark({ area: "course", key: "hello/quiz/a" }, rows, units, modules)).toBeNull();
    expect(planBulkMark({ area: "course", key: "hello/check/t" }, rows, units, modules)).toBeNull();
    // A Quick Check form takes no marks.
    expect(planBulkMark({ area: "course", key: "hello/check" }, rows, units, modules)).toBeNull();
    expect(planBulkMark({ area: "campaign", key: "empty" }, rows, units, modules)).toBeNull();
    expect(planBulkMark({ area: "campaign", key: "keep/gone" }, rows, units, modules)).toBeNull();
    expect(markState({ area: "course", key: "hello/print/zzz" }, rows[0], units, modules)).toBeNull();
  });

  it("finds one task's state the way the tree shows it", () => {
    const cal = rows.find((row) => row.uid === "cal")!;
    const dee = rows.find((row) => row.uid === "dee")!;
    const state = (key: string, row: ReportRow) => markState({ area: "course", key }, row, units, modules);
    expect(state("hello/print/a", cal)).toEqual({ kind: "earned", text: "Done" });
    expect(state("hello/print/b", cal)).toEqual({ kind: "open", text: "Not done yet" });
    expect(state("hello/print/b", dee)?.kind).toBe("covered");
    expect(state("hello", dee)).toEqual({ kind: "marked", mark });
  });

  it("tells the teacher what happened in a sentence", () => {
    expect(bulkDoneText(26, 4)).toBe("Marked for 26 students. 4 already had it.");
    expect(bulkDoneText(1, 0)).toBe("Marked for 1 student.");
    expect(bulkDoneText(0, 3)).toBe("All 3 students already have it.");
    expect(bulkDoneText(0, 1)).toBe("That student already has it.");
    const plan = { target: { area: "course" as const, key: "hello" }, label: "Hello, World", entries: [], had: 0 };
    expect(bulkConfirmText({ ...plan, entries: [{ uid: "a", area: "course", key: "hello" }] })).toBe(
      "Mark Hello, World complete for 1 student?",
    );
  });
});

describe("labels", () => {
  it("names the thing from the unit or module down", () => {
    const course = (key: string) => markTargetLabel({ area: "course", key }, units, modules);
    const campaign = (key: string) => markTargetLabel({ area: "campaign", key }, units, modules);
    expect(course("hello")).toBe("Hello, World");
    expect(course("hello/print/a")).toBe("Hello, World › Printing › Say hello");
    expect(course("hello/print/b")).toBe("Hello, World › Printing › Task 2");
    expect(campaign("keep")).toBe("First Words");
    expect(campaign("keep/l1")).toBe("First Words › The cabin door");
    expect(campaign("nope")).toBeNull();
    expect(taskLabel({ title: "  " }, 2)).toBe("Task 3");
  });

  it("says who marked it and on what day", () => {
    expect(markedByText(mark, "en-US")).toBe("Marked by Mr. Weska · Dec 2");
    expect(markedByText({ at: mark.at, by: mark.by }, "en-US")).toBe("Marked by carter.weska@school.org · Dec 2");
    expect(markedByText({ at: "soon", by: mark.by }, "en-US")).toBe("Marked by carter.weska@school.org · soon");
  });
});

describe("the bulk panel's menus", () => {
  it("offers units and modules with lessons first", () => {
    expect(bulkWhatChoices(units, modules)).toEqual({
      course: [{ value: "course:hello", label: "Hello, World" }],
      campaign: [{ value: "campaign:keep", label: "First Words" }],
    });
  });

  it("offers the whole thing or one part of it, then a lesson's tasks", () => {
    expect(bulkPartChoices("course:hello", units, modules).map((choice) => choice.label)).toEqual([
      "Whole unit",
      "Printing",
      "Quick quiz",
      "Extra practice (optional)",
    ]);
    expect(bulkPartChoices("campaign:keep", units, modules)).toEqual([
      { value: "", label: "Whole module" },
      { value: "l1", label: "The cabin door" },
      { value: "l2", label: "Mar'tu" },
      { value: "l3", label: "The road" },
    ]);
    expect(bulkPartChoices("", units, modules)).toEqual([]);
    expect(bulkTaskChoices("course:hello", "print", units)).toEqual([
      { value: "", label: "Whole item" },
      { value: "a", label: "Say hello" },
      { value: "b", label: "Task 2" },
    ]);
    expect(bulkTaskChoices("course:hello", "quiz", units)).toEqual([]);
    expect(bulkTaskChoices("course:hello", "", units)).toEqual([]);
    expect(bulkTaskChoices("campaign:keep", "l1", units)).toEqual([]);
  });

  it("turns the three picks into one key", () => {
    expect(bulkTarget("", "", "")).toBeNull();
    expect(bulkTarget("course:hello", "", "")).toEqual({ area: "course", key: "hello" });
    expect(bulkTarget("course:hello", "print", "")).toEqual({ area: "course", key: "hello/print" });
    expect(bulkTarget("course:hello", "print", "b")).toEqual({ area: "course", key: "hello/print/b" });
    expect(bulkTarget("campaign:keep", "", "")).toEqual({ area: "campaign", key: "keep" });
    expect(bulkTarget("campaign:keep", "l2", "x")).toEqual({ area: "campaign", key: "keep/l2" });
  });
});

describe("on the real course and campaign", () => {
  it("marks every unit and module whole, and covers each core item, the Readiness Check's too", async () => {
    const { publishedUnits, teacherUnitOutline } = await import("../course/registry");
    const { campaignOutline } = await import("../lesson/modules");
    const realUnits = publishedUnits().map(teacherUnitOutline);
    const realModules = campaignOutline();
    const marks: CourseMarks = Object.fromEntries(realUnits.map((unit) => [unit.id, mark]));
    const tree = courseTree(realUnits, emptyProgress(), marks);
    for (const unit of tree) {
      expect(unit.state.kind).toBe("marked");
      const source = realUnits.find((entry) => entry.id === unit.target.key)!;
      for (const item of unit.children) {
        const optional = source.items.find((entry) => entry.id === item.target.key.split("/")[1])?.optional;
        if (!optional) expect(item.state).toEqual({ kind: "covered", text: "Marked with the whole unit" });
      }
    }
    // Every lesson task has a name to mark it by.
    const tasks = tree.flatMap((unit) => unit.children.flatMap((item) => item.children));
    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.every((task) => task.label.length > 0)).toBe(true);
    const campaignMarks = Object.fromEntries(realModules.map((module) => [module.id, mark]));
    for (const module of campaignTree(realModules, undefined, campaignMarks)) {
      expect(module.state.kind).toBe("marked");
      expect(module.children.every((lesson) => lesson.state.kind === "covered")).toBe(true);
    }
  });
});
