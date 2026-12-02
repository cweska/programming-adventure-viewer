import { describe, expect, it } from "vitest";
import type { RunResult } from "../languages/types";
import { makeValidModule } from "./fixtures";
import {
  canContinueImmediately,
  commitProgress,
  gradeRun,
  nextTheaterState,
  partStatus,
  showsContinue,
  visibleLessons,
} from "./progression";

function runResult(overrides: Partial<RunResult> = {}): RunResult {
  return {
    ok: true,
    stdout: "",
    stderr: "",
    traceback: "",
    checks: [],
    stageEvents: [],
    ...overrides,
  };
}

describe("progression", () => {
  const module = makeValidModule();
  const story = module.lessons[0].beats[0];
  const challenge = module.lessons[0].beats[1];
  const interactive = module.lessons[1].beats[0];

  it("lets a story beat continue immediately", () => {
    expect(canContinueImmediately(story)).toBe(true);
    expect(canContinueImmediately(challenge)).toBe(false);
    const grade = gradeRun(story, runResult({ ok: false, traceback: "NameError: name 'x' is not defined" }));
    expect(grade.canContinue).toBe(true);
  });

  it("unlocks continue when a challenge passes", () => {
    const grade = gradeRun(
      challenge,
      runResult({
        checks: [{ name: "oil lights the torch", passed: true, message: "" }],
      }),
    );
    expect(grade.passed).toBe(true);
    expect(grade.canContinue).toBe(true);
    expect(grade.feedback).toBe("The torches catch.");
    expect(grade.failedChecks).toEqual([]);
  });

  it("stays on the beat and surfaces fail feedback plus the failed check", () => {
    const grade = gradeRun(
      challenge,
      runResult({
        checks: [{ name: "oil lights the torch", passed: false, message: "Passing oil should return lit" }],
      }),
    );
    expect(grade.passed).toBe(false);
    expect(grade.canContinue).toBe(false);
    expect(grade.feedback).toBe("The sconces stay cold.");
    expect(grade.failedChecks).toEqual([
      { name: "oil lights the torch", message: "Passing oil should return lit" },
    ]);
  });

  it("updates theater state from interactive stage events", () => {
    const theater = nextTheaterState(interactive, [
      { type: "say", text: "I seek entry." },
      { type: "flare" },
      { type: "focus", imageId: "keeper" },
    ]);
    expect(theater.caption).toBe("I seek entry.");
    expect(theater.flareToken).toBe(1);
    expect(theater.focusedImageId).toBe("keeper");
  });

  it("does not write classroom progress in preview mode", async () => {
    const writes: string[] = [];
    await expect(
      commitProgress(true, () => {
        writes.push("preview");
      }),
    ).resolves.toBe(false);
    expect(writes).toEqual([]);

    await expect(
      commitProgress(false, () => {
        writes.push("saved");
      }),
    ).resolves.toBe(true);
    expect(writes).toEqual(["saved"]);
  });

  it("keeps a finished lesson finished, and says when that is all a save does", () => {
    expect(partStatus("in_progress", false)).toEqual({ status: "in_progress", again: false });
    // Running the last part of a finished lesson again: still finished, and not news for the teacher.
    expect(partStatus("in_progress", true)).toEqual({ status: "completed", again: true });
    // Finishing the lesson is news, whether or not this browser thought it was finished already.
    expect(partStatus("completed", false)).toEqual({ status: "completed", again: false });
    expect(partStatus("completed", true)).toEqual({ status: "completed", again: false });
  });

  it("shows Continue on a passed part, and at the end only when there is somewhere to go or something to tell", () => {
    const base = { partPassed: false, endOfModule: false, finished: false, marked: false, ownsPart: true };
    expect(showsContinue({ ...base, part: undefined })).toBe(false);
    expect(showsContinue({ ...base, part: story })).toBe(true);
    expect(showsContinue({ ...base, part: challenge })).toBe(false);
    expect(showsContinue({ ...base, part: challenge, partPassed: true })).toBe(true);
    // A finished lesson that isn't the last one continues to the next.
    expect(showsContinue({ ...base, part: challenge, partPassed: true, finished: true })).toBe(true);
    // The end of the last lesson, finished: nothing to continue to.
    const end = { ...base, part: challenge, partPassed: true, endOfModule: true };
    expect(showsContinue({ ...end, finished: true })).toBe(false);
    expect(showsContinue(end)).toBe(true);
  });

  it("lets a student finish a marked last lesson themselves, once they passed its last part", () => {
    const end = { part: challenge, partPassed: true, endOfModule: true, finished: false, marked: true };
    // The mark counts the part as passed on screen, but the student didn't pass it (or didn't get there).
    expect(showsContinue({ ...end, ownsPart: false })).toBe(false);
    // They passed it themselves: Continue tells the class they finished.
    expect(showsContinue({ ...end, ownsPart: true })).toBe(true);
    // And once they did, the end is the end.
    expect(showsContinue({ ...end, ownsPart: true, finished: true })).toBe(false);
    // Before the end, the mark lets them go on as usual.
    expect(showsContinue({ ...end, endOfModule: false, ownsPart: false })).toBe(true);
  });

  it("shows published lessons in order", () => {
    expect(visibleLessons(module).map((lesson) => lesson.id)).toEqual(["gate"]);
  });
});
