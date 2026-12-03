import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NO_MARKS,
  clearCourseMarks,
  getCourseMarks,
  itemMark,
  markPath,
  normalizeCampaignMarks,
  normalizeMarks,
  setCourseMarks,
  takesMarks,
  taskMark,
} from "./marks";

const mark = { at: "2026-12-02T10:41:00.000Z", by: "carter.weska@school.org", byName: "Mr. Weska" };

describe("mark paths", () => {
  it("are the course's own keys: a unit, an item, or one of a lesson's tasks", () => {
    expect(markPath("hello")).toBe("hello");
    expect(markPath("hello", "lesson")).toBe("hello/lesson");
    expect(markPath("hello", "lesson", "a")).toBe("hello/lesson/a");
  });
});

describe("normalizeMarks", () => {
  it("keeps marks on course paths, with only a mark's fields", () => {
    const marks = normalizeMarks({
      hello: { ...mark, note: "extra" },
      "hello/lesson": { at: mark.at, by: mark.by },
      "hello/lesson/a": mark,
    });
    expect(marks).toEqual({ hello: mark, "hello/lesson": { at: mark.at, by: mark.by }, "hello/lesson/a": mark });
    expect(Object.isFrozen(marks)).toBe(true);
  });

  it("drops what isn't a mark on a course path", () => {
    const marks = normalizeMarks({
      "Hello/Lesson": mark,
      "a/b/c/d": mark,
      "a//b": mark,
      "": mark,
      "hello/no-time": { by: mark.by },
      "hello/no-teacher": { at: mark.at },
      "hello/text": "done",
      "hello/list": [mark],
      "hello/ok": mark,
    });
    expect(Object.keys(marks)).toEqual(["hello/ok"]);
    for (const bad of [null, undefined, "x", 5, [mark]]) expect(normalizeMarks(bad)).toBe(NO_MARKS);
    expect(normalizeMarks({ "BAD KEY": mark })).toBe(NO_MARKS);
  });

  it("keeps campaign marks on a module or one of its lessons", () => {
    const marks = normalizeCampaignMarks({ emberkeep: mark, "emberkeep/first-words": mark, "a/b/c": mark, "x/": mark });
    expect(Object.keys(marks).sort()).toEqual(["emberkeep", "emberkeep/first-words"]);
    expect(normalizeCampaignMarks(undefined)).toBe(NO_MARKS);
  });
});

describe("which mark counts", () => {
  const lesson = { id: "lesson", kind: "lesson" as const, optional: false };
  const challenge = { id: "challenge", kind: "challenge" as const, optional: true };
  const form = { id: "qc1-a", kind: "testout" as const, optional: true };
  const questions = { id: "qc1-a-questions", kind: "quiz" as const, optional: true };
  const article = { id: "article", kind: "article" as const, optional: false };

  it("counts an item's own mark, and the unit's for core items only", () => {
    expect(itemMark({ "hello/lesson": mark }, "hello", lesson)).toEqual(mark);
    expect(itemMark({ hello: mark }, "hello", lesson)).toEqual(mark);
    expect(itemMark({ hello: mark }, "hello", challenge)).toBeUndefined();
    expect(itemMark({ "hello/challenge": mark }, "hello", challenge)).toEqual(mark);
    expect(itemMark({ "other/lesson": mark, other: mark }, "hello", lesson)).toBeUndefined();
    expect(itemMark(NO_MARKS, "hello", lesson)).toBeUndefined();
  });

  it("counts a required form's mark for its questions too", () => {
    const required = { id: "rc-part1-a", kind: "testout" as const, optional: false };
    const itsQuestions = { id: "rc-part1-a-questions", kind: "quiz" as const, optional: false };
    expect(itemMark({ "ready/rc-part1-a": mark }, "ready", itsQuestions)).toEqual(mark);
    expect(itemMark({ "ready/rc-part1-a": mark }, "ready", required)).toEqual(mark);
    expect(itemMark({ "ready/rc-part1-b": mark }, "ready", itsQuestions)).toBeUndefined();
    expect(itemMark({ ready: mark }, "ready", required)).toEqual(mark);
  });

  it("counts no mark on an optional test-out form or its questions: a mark can't pass a Quick Check", () => {
    expect(takesMarks(form)).toBe(false);
    expect(takesMarks(questions)).toBe(false);
    expect(takesMarks(challenge)).toBe(true);
    expect(itemMark({ "hello/qc1-a": mark }, "hello", form)).toBeUndefined();
    expect(itemMark({ "hello/qc1-a": mark, "hello/qc1-a-questions": mark }, "hello", questions)).toBeUndefined();
    expect(taskMark({ "hello/qc1-a": mark, hello: mark }, "hello", form, "t1")).toBeUndefined();
  });

  it("counts a task mark on a lesson's exercises only", () => {
    expect(taskMark({ "hello/lesson/a": mark }, "hello", lesson, "a")).toEqual(mark);
    expect(taskMark({ "hello/lesson/a": mark }, "hello", lesson, "b")).toBeUndefined();
    expect(taskMark({ "hello/lesson": mark }, "hello", lesson, "b")).toEqual(mark);
    expect(taskMark({ hello: mark }, "hello", lesson, "b")).toEqual(mark);
    // A Quick Check's tasks are an assessment, and an article's try-it is part of the article.
    expect(taskMark({ "hello/qc1-a/t1": mark }, "hello", form, "t1")).toBeUndefined();
    expect(taskMark({ "hello/article/try-it": mark }, "hello", article, "try-it")).toBeUndefined();
  });
});

describe("the signed-in student's marks", () => {
  afterEach(() => {
    clearCourseMarks();
    vi.unstubAllGlobals();
  });

  it("live in memory only: nothing of them is saved in the browser", () => {
    const written: string[] = [];
    vi.stubGlobal("window", {
      localStorage: { getItem: () => null, setItem: (key: string) => written.push(key), removeItem: () => undefined },
    });
    expect(getCourseMarks()).toBe(NO_MARKS);
    const marks = normalizeMarks({ "hello/lesson": mark });
    setCourseMarks(marks);
    expect(getCourseMarks()).toBe(marks);
    clearCourseMarks();
    expect(getCourseMarks()).toBe(NO_MARKS);
    expect(written).toEqual([]);
  });
});
