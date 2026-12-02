import { describe, expect, it } from "vitest";
import { emptyExercise, emptyProgress } from "../course/progress";
import { isEmptyCourseProgress, mergeCourseProgress, sameCourseProgress, summarizeCourse } from "./merge";

describe("mergeCourseProgress", () => {
  it("keeps every pass from both copies and this browser's code", () => {
    const local = emptyProgress();
    local.exercises["hello-world/print/a"] = {
      ...emptyExercise(),
      code: "print('mine')",
      passed: ["cp1"],
      failedRuns: 2,
      hintsUsed: { cp1: 1 },
      firstSeenAt: 2000,
      activeMs: 60000,
    };
    const remote = emptyProgress();
    remote.exercises["hello-world/print/a"] = {
      ...emptyExercise(),
      code: "print('other laptop')",
      passed: ["cp2"],
      done: true,
      failedRuns: 5,
      hintsUsed: { cp1: 0, cp2: 3 },
      firstSeenAt: 1000,
      activeMs: 30000,
    };
    remote.exercises["lists/walls/a"] = { ...emptyExercise(), passed: ["x"], done: true };
    const merged = mergeCourseProgress(local, remote);
    const exercise = merged.exercises["hello-world/print/a"];
    expect(exercise.code).toBe("print('mine')");
    expect(exercise.passed.sort()).toEqual(["cp1", "cp2"]);
    expect(exercise.done).toBe(true);
    expect(exercise.failedRuns).toBe(5);
    expect(exercise.hintsUsed).toEqual({ cp1: 1, cp2: 3 });
    expect(exercise.firstSeenAt).toBe(1000);
    expect(exercise.activeMs).toBe(60000);
    expect(merged.exercises["lists/walls/a"].done).toBe(true);
  });

  it("keeps the best quiz score, read marks, test-outs and readiness dates", () => {
    const local = emptyProgress();
    local.quizzes["loops/quiz"] = { best: 60, attempts: 1, right: ["q1"] };
    local.read["loops/intro"] = true;
    local.settings = { preset: "short" };
    local.readiness = { "readiness-check": { coreDoneAt: 500 } };
    const remote = emptyProgress();
    remote.quizzes["loops/quiz"] = { best: 90, attempts: 3, right: ["q2"] };
    remote.testedOut["hello-world"] = true;
    remote.settings = { preset: "more", readAloud: true };
    remote.readiness = { "readiness-check": { coreDoneAt: 300, recheckOpen: true } };
    const merged = mergeCourseProgress(local, remote);
    expect(merged.quizzes["loops/quiz"].best).toBe(90);
    expect(merged.quizzes["loops/quiz"].attempts).toBe(3);
    expect(merged.quizzes["loops/quiz"].right?.sort()).toEqual(["q1", "q2"]);
    expect(merged.read["loops/intro"]).toBe(true);
    expect(merged.testedOut["hello-world"]).toBe(true);
    expect(merged.settings.preset).toBe("short");
    expect(merged.settings.readAloud).toBe(true);
    expect(merged.readiness?.["readiness-check"]).toEqual({ coreDoneAt: 300, recheckOpen: true });
  });

  it("treats a broken copy as empty", () => {
    const local = emptyProgress();
    local.read["a/b"] = true;
    expect(mergeCourseProgress(local, "not progress").read).toEqual({ "a/b": true });
    expect(mergeCourseProgress(null, local).read).toEqual({ "a/b": true });
  });
});

describe("sameCourseProgress", () => {
  it("ignores the order things are listed in, but not what they are", () => {
    const one = { ...emptyExercise(), done: true };
    const left = { ...emptyProgress(), exercises: { "u/a/one": one, "u/a/two": emptyExercise() } };
    const right = { ...emptyProgress(), exercises: { "u/a/two": emptyExercise(), "u/a/one": one } };
    expect(JSON.stringify(left)).not.toBe(JSON.stringify(right));
    expect(sameCourseProgress(left, right)).toBe(true);
    expect(sameCourseProgress(left, { ...right, exercises: { ...right.exercises, "u/a/two": one } })).toBe(false);
    expect(sameCourseProgress(left, { ...left, read: { "u/a": true } })).toBe(false);
  });
});

describe("summaries", () => {
  it("counts what the teacher's table shows", () => {
    const progress = emptyProgress();
    expect(isEmptyCourseProgress(progress)).toBe(true);
    progress.exercises["a/b"] = { ...emptyExercise(), done: true, activeMs: 90000 };
    progress.exercises["a/c"] = { ...emptyExercise(), activeMs: 30000 };
    progress.quizzes["a/q"] = { best: 50, attempts: 1 };
    expect(isEmptyCourseProgress(progress)).toBe(false);
    expect(summarizeCourse(progress)).toEqual({
      exercisesDone: 1,
      exercisesStarted: 2,
      quizzesTaken: 1,
      unitsTestedOut: 0,
      activeMinutes: 2,
    });
  });
});
