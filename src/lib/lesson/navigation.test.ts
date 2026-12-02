import { describe, expect, it } from "vitest";
import { emberkeepModule } from "./emberkeep";
import { findModule } from "./modules";
import {
  canGoForward,
  completeNavigation,
  createPartNavigation,
  earnedNavigation,
  earnedParts,
  goBack,
  goForward,
  navigationFromProgress,
  navigationFromSave,
  ownsPart,
  ownsShownPart,
  partLabel,
  recordEarnedPass,
  recordPass,
  setPartCode,
} from "./navigation";
import { requiresPass } from "./schema";

const parts = emberkeepModule.lessons[0].beats;

describe("part navigation", () => {
  it("labels parts for the student", () => {
    expect(partLabel(0, parts.length)).toBe("Part 1 of 15");
    expect(partLabel(14, parts.length)).toBe("Part 15 of 15");
  });

  it("keeps Forward locked on the first coding part until it passes", () => {
    const start = createPartNavigation(parts);
    expect(start.index).toBe(0);
    expect(start.unlocked).toBe(0);
    expect(canGoForward(start, parts.length)).toBe(false);
    expect(start.code[0]).toContain('print("ember")');
    expect(goForward(start, parts)).toBe(start);
  });

  it("unlocks the next part only after a coding part passes", () => {
    let state = recordPass(createPartNavigation(parts), parts);
    expect(state.passed[0]).toBe(true);
    expect(state.unlocked).toBe(1);
    state = goForward(state, parts);
    expect(state.index).toBe(1);
    expect(canGoForward(state, parts.length)).toBe(false);
    expect(goForward(state, parts).index).toBe(1);
  });

  it("lets a story part unlock the next part and stops Forward on the following coding part", () => {
    let state = createPartNavigation(parts);
    for (let index = 0; index < 4; index += 1) {
      state = recordPass(state, parts);
      state = goForward(state, parts);
    }
    expect(state.index).toBe(4);
    expect(parts[4]?.activity).toBeUndefined();
    expect(state.code[4]).toContain("Listen to the scene");
    expect(canGoForward(state, parts.length)).toBe(true);

    state = goForward(state, parts);
    expect(state.index).toBe(5);
    expect(canGoForward(state, parts.length)).toBe(false);
    expect(goForward(state, parts)).toBe(state);
  });

  it("restores the previous part's code and does not erase a later pass", () => {
    let state = recordPass(createPartNavigation(parts), parts);
    state = goForward(state, parts);
    state = setPartCode(state, 1, 'print("draft")\n');
    state = recordPass(state, parts);
    const returned = goBack(state);

    expect(returned.index).toBe(0);
    expect(returned.code[0]).toContain('print("ember")');
    expect(returned.passed[1]).toBe(true);
    expect(returned.unlocked).toBe(2);

    const again = goForward(returned, parts);
    expect(again.index).toBe(1);
    expect(again.code[1]).toBe('print("draft")\n');
    expect(goForward(again, parts).index).toBe(2);
  });

  it("keeps earlier passes when resuming a later part", () => {
    const resumed = navigationFromProgress(parts, 6, 'word = "keep"\n', false);
    expect(resumed.index).toBe(6);
    expect(resumed.passed[1]).toBe(true);
    expect(resumed.unlocked).toBe(6);
    expect(goBack(resumed).passed[1]).toBe(true);
    expect(canGoForward(resumed, parts.length)).toBe(false);
  });

  it("rebuilds a saved lesson with each part's code and the furthest part still open", () => {
    const code = parts.map(() => undefined as string | undefined);
    code[1] = 'print("draft")\n';
    const passed = parts.map((_, index) => index < 2);
    const saved = navigationFromSave(parts, { index: 1, reached: 2, passed, code });
    expect(saved.index).toBe(1);
    expect(saved.code[1]).toBe('print("draft")\n');
    expect(saved.code[0]).toContain('print("ember")');
    expect(saved.unlocked).toBe(2);
    expect(canGoForward(saved, parts.length)).toBe(true);
    expect(canGoForward(goForward(saved, parts), parts.length)).toBe(false);

    const clamped = navigationFromSave(parts, { index: 99, reached: -1, passed: [], code: [] });
    expect(clamped.index).toBe(parts.length - 1);
  });

  it("opens story parts at once but holds a part with a board goal until it is passed", () => {
    const leyline = findModule("leylines-awaken")?.lessons[0].beats ?? [];
    const start = createPartNavigation(leyline);
    expect(start.unlocked).toBe(3);
    const atDoor = navigationFromProgress(leyline, 3, "", false);
    expect(leyline[3]?.board?.goal?.type).toBe("reach");
    expect(canGoForward(atDoor, leyline.length)).toBe(false);
    const passed = recordPass(atDoor, leyline);
    expect(passed.passed[3]).toBe(true);
    expect(passed.unlocked).toBe(5);
  });
});

describe("a lesson a teacher marked complete", () => {
  /** Parts 0 to 2 passed by the student, who is on part 3 with their own code there. */
  function ownPlay() {
    let state = createPartNavigation(parts);
    for (let index = 0; index < 3; index += 1) state = goForward(recordPass(state, parts), parts);
    return setPartCode(state, 3, "# my try\n");
  }

  it("opens every part and counts each as passed, keeping the part on screen and the code", () => {
    const own = ownPlay();
    const marked = completeNavigation(own, parts);
    expect(marked.index).toBe(3);
    expect(marked.code).toEqual(own.code);
    expect(marked.passed.every(Boolean)).toBe(true);
    expect(marked.unlocked).toBe(parts.length - 1);
    expect(canGoForward(marked, parts.length)).toBe(true);
    let end = marked;
    while (canGoForward(end, parts.length)) end = goForward(end, parts);
    expect(end.index).toBe(parts.length - 1);
    expect(completeNavigation(createPartNavigation([]), []).unlocked).toBe(0);
  });

  it("keeps apart what the student did: their passes, their reach, the code on screen", () => {
    const own = ownPlay();
    let shown = completeNavigation(own, parts);
    shown = goForward(goForward(shown, parts), parts);
    shown = setPartCode(shown, 5, "# looked ahead\n");
    const earned = earnedNavigation(shown, earnedParts(own), 3, parts);
    expect(earned.passed).toEqual(own.passed);
    expect(earned.unlocked).toBe(own.unlocked);
    // Forward through parts only the mark opened isn't a place the student reached.
    expect(earned.index).toBe(own.unlocked);
    expect(earned.code[3]).toBe("# my try\n");
    expect(earned.code[5]).toBe("# looked ahead\n");
    // Back inside what they reached, the part on screen stays.
    expect(earnedNavigation(goBack(goBack(goBack(goBack(shown)))), earnedParts(own), 3, parts).index).toBe(1);
  });

  it("counts the part the class was told about (a run there) as reached", () => {
    const own = ownPlay();
    const shown = { ...completeNavigation(own, parts), index: 7 };
    expect(earnedNavigation(shown, earnedParts(own), 7, parts).index).toBe(7);
    expect(earnedNavigation(shown, earnedParts(own), 99, parts).unlocked).toBe(parts.length - 1);
  });

  it("makes a part the student passes their own, and opens what it opens", () => {
    const own = ownPlay();
    expect(requiresPass(parts[3])).toBe(true);
    expect(ownsPart(own, 3, parts)).toBe(false);
    const passed = recordEarnedPass(earnedParts(own), 3, parts);
    expect(passed.passed[3]).toBe(true);
    expect(passed.unlocked).toBeGreaterThan(3);
    // Passing a part further on (only the mark opened it) makes the student reach it too.
    const later = recordEarnedPass(earnedParts(own), 8, parts);
    expect(later.passed[8]).toBe(true);
    expect(later.passed[3]).toBe(false);
    expect(later.unlocked).toBeGreaterThanOrEqual(8);
  });

  it("says whether the student can move on from a part on their own", () => {
    const own = ownPlay();
    const earned = earnedNavigation(completeNavigation(own, parts), earnedParts(own), 3, parts);
    expect(ownsPart(earned, 0, parts)).toBe(true);
    expect(ownsPart(earned, 3, parts)).toBe(false);
    expect(ownsPart(earned, parts.length - 1, parts)).toBe(false);
    expect(ownsPart(earned, parts.length, parts)).toBe(false);
    // A story part is the student's own once they reach it.
    expect(parts[4]?.activity).toBeUndefined();
    expect(ownsPart({ ...earned, unlocked: 4 }, 4, parts)).toBe(true);
    expect(ownsPart(completeNavigation(own, parts), parts.length - 1, parts)).toBe(true);
  });

  it("lets the student finish the last part themselves, but not by going Forward to it", () => {
    const last = parts.length - 1;
    expect(requiresPass(parts[last])).toBe(true);
    // Everything up to the last part passed by the student, who is on it now.
    let own = createPartNavigation(parts);
    while (own.index < last) own = goForward(recordPass(own, parts), parts);
    const shown = completeNavigation(own, parts);
    expect(ownsShownPart(shown, earnedParts(own), last, parts)).toBe(false);
    expect(ownsShownPart(shown, recordEarnedPass(earnedParts(own), last, parts), last, parts)).toBe(true);
    // Forward through the mark to the last part, then a pass there, is the student's own work too.
    const early = ownPlay();
    const atEnd = { ...completeNavigation(early, parts), index: last };
    expect(ownsShownPart(atEnd, earnedParts(early), 3, parts)).toBe(false);
    expect(ownsShownPart(atEnd, recordEarnedPass(earnedParts(early), last, parts), 3, parts)).toBe(true);
    // No mark opened the lesson: all of it is the student's.
    expect(ownsShownPart(atEnd, null, 3, parts)).toBe(true);
  });
});
