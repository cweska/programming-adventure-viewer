import { describe, expect, it } from "vitest";
import type { CourseProgress } from "./contracts";
import {
  emptyProgress,
  withExercise,
  withQuiz,
  withQuizExplained,
  withRead,
  withReadiness,
  withSettings,
  withTestedOut,
  type ProgressUpdate,
} from "./progress";
import { courseHasWork, courseWorkSummary, courseWorkText, unitsText, type UnitName } from "./progress-summary";

const units: UnitName[] = [1, 2, 3, 4, 5, 6].map((order) => ({ id: `unit-${order}`, order, title: `Unit ${order}` }));

function progress(...updates: ProgressUpdate[]): CourseProgress {
  return updates.reduce((current, update) => update(current), emptyProgress());
}

const done = (key: string) => withExercise(key, (previous) => ({ ...previous, done: true, passed: ["a"] }));

describe("courseWorkSummary", () => {
  it("finds no work in pages that were only opened", () => {
    const opened = progress(
      withExercise("unit-1/hello/one", (previous) => ({ ...previous, firstSeenAt: 1, activeMs: 60_000 })),
      withRead("unit-1/cheatsheet"),
      withSettings({ preset: "short" }),
      withReadiness("unit-1", { coreDoneAt: 5 }),
      withQuizExplained("unit-1/check", "q1"),
    );
    expect(courseHasWork(opened)).toBe(false);
    expect(courseWorkSummary(opened, units)).toEqual({
      hasWork: false,
      tasksDone: 0,
      quizzesTaken: 0,
      unitOrders: [],
      testedOut: [],
    });
    expect(courseWorkText(courseWorkSummary(opened, units))).toBe("");
  });

  it("counts a task done, passed, run or typed in, a quiz taken, and a unit tested out", () => {
    const cases: ProgressUpdate[] = [
      done("unit-1/a/one"),
      withExercise("unit-1/a/one", (previous) => ({ ...previous, passed: ["first"] })),
      withExercise("unit-1/a/one", (previous) => ({ ...previous, failedRuns: 1 })),
      withExercise("unit-1/a/one", (previous) => ({ ...previous, code: "print('hi')\n" })),
      withQuiz("unit-1/check", 40),
      (current) => ({ ...current, quizzes: { "unit-1/check": { best: 0, attempts: 0, right: ["q1"] } } }),
      withTestedOut("unit-1"),
    ];
    for (const update of cases) {
      expect(courseHasWork(progress(update))).toBe(true);
      expect(courseWorkSummary(progress(update), units).unitOrders).toEqual([1]);
    }
  });

  it("counts finished tasks in every unit, but names only units this site has", () => {
    const summary = courseWorkSummary(
      progress(done("unit-3/a/one"), done("unit-1/a/one"), done("old-unit/a/one"), withQuiz("unit-2/check", 80)),
      units,
    );
    expect(summary).toEqual({ hasWork: true, tasksDone: 3, quizzesTaken: 1, unitOrders: [1, 2, 3], testedOut: [] });
  });

  it("lists units tested out of", () => {
    const summary = courseWorkSummary(progress(withTestedOut("unit-2"), withTestedOut("unit-5")), units);
    expect(summary.testedOut).toEqual([2, 5]);
    expect(summary.unitOrders).toEqual([2, 5]);
  });
});

describe("courseWorkText", () => {
  it("names units as ranges when three or more are in a row", () => {
    expect(unitsText([4])).toBe("Unit 4");
    expect(unitsText([1, 2])).toBe("Units 1 and 2");
    expect(unitsText([1, 2, 3])).toBe("Units 1–3");
    expect(unitsText([1, 2, 5])).toBe("Units 1, 2 and 5");
    expect(unitsText([1, 2, 3, 6])).toBe("Units 1–3 and 6");
    expect(unitsText([1, 3, 4, 5, 6])).toBe("Units 1 and 3–6");
    expect(unitsText([])).toBe("");
  });

  it("says how much was done, in a line a student can read", () => {
    const many = Array.from({ length: 14 }, (_, index) => done(`unit-${(index % 3) + 1}/a/${index}`));
    expect(courseWorkText(courseWorkSummary(progress(...many), units))).toBe(
      "Intro to Python: Units 1–3, 14 tasks done",
    );
    expect(courseWorkText(courseWorkSummary(progress(done("unit-4/a/one")), units))).toBe(
      "Intro to Python: Unit 4, 1 task done",
    );
    expect(
      courseWorkText(
        courseWorkSummary(
          progress(
            done("unit-1/a/one"),
            done("unit-2/a/one"),
            done("unit-5/a/one"),
            withQuiz("unit-1/q", 50),
            withQuiz("unit-2/q", 50),
          ),
          units,
        ),
      ),
    ).toBe("Intro to Python: Units 1, 2 and 5, 3 tasks done, 2 quizzes");
    expect(courseWorkText(courseWorkSummary(progress(withQuiz("unit-2/q", 50)), units))).toBe(
      "Intro to Python: Unit 2, 1 quiz",
    );
    expect(courseWorkText(courseWorkSummary(progress(withTestedOut("unit-1"), done("unit-2/a/one")), units))).toBe(
      "Intro to Python: Units 1 and 2, 1 task done, tested out of Unit 1",
    );
  });

  it("says work was started when nothing is finished yet", () => {
    const started = progress(withExercise("unit-2/a/one", (previous) => ({ ...previous, code: "x = 1\n" })));
    expect(courseWorkText(courseWorkSummary(started, units))).toBe("Intro to Python: work started in Unit 2");
    const unknown = progress(withExercise("old/a/one", (previous) => ({ ...previous, failedRuns: 2 })));
    expect(courseWorkText(courseWorkSummary(unknown, units))).toBe("Intro to Python: work started");
  });
});
