import { requiresPass, type Beat } from "./schema";
import { starterFor } from "./progression";

export type PartNavigation = {
  index: number;
  unlocked: number;
  passed: boolean[];
  code: string[];
};

export function partLabel(index: number, count: number): string {
  return `Part ${index + 1} of ${count}`;
}

export function canGoBack(state: PartNavigation): boolean {
  return state.index > 0;
}

export function canGoForward(state: PartNavigation, partCount: number): boolean {
  return state.index < state.unlocked && state.index < partCount - 1;
}

function refreshUnlock(state: PartNavigation, parts: Beat[]): PartNavigation {
  let unlocked = Math.max(state.unlocked, state.index);
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    const open = part ? !requiresPass(part) : false;
    const passed = state.passed[index] === true;
    if ((open || passed) && index <= unlocked && index + 1 < parts.length) {
      unlocked = Math.max(unlocked, index + 1);
    }
  }
  return { ...state, unlocked };
}

export function createPartNavigation(parts: Beat[]): PartNavigation {
  return refreshUnlock(
    {
      index: 0,
      unlocked: 0,
      passed: parts.map(() => false),
      code: parts.map((part) => starterFor(part)),
    },
    parts,
  );
}

export function navigationFromProgress(
  parts: Beat[],
  index: number,
  latestCode: string,
  completed: boolean,
): PartNavigation {
  const safeIndex = Math.min(Math.max(index, 0), Math.max(parts.length - 1, 0));
  const passed = parts.map((_, partIndex) => completed || partIndex < safeIndex);
  const code = parts.map((part, partIndex) =>
    partIndex === safeIndex && latestCode ? latestCode : starterFor(part),
  );
  return refreshUnlock(
    {
      index: safeIndex,
      unlocked: completed ? Math.max(parts.length - 1, 0) : safeIndex,
      passed,
      code,
    },
    parts,
  );
}

export function navigationFromSave(
  parts: Beat[],
  saved: { index: number; reached: number; passed: boolean[]; code: Array<string | undefined> },
): PartNavigation {
  const last = Math.max(parts.length - 1, 0);
  const index = Math.min(Math.max(saved.index, 0), last);
  const reached = Math.min(Math.max(saved.reached, index), last);
  return refreshUnlock(
    {
      index,
      unlocked: reached,
      passed: parts.map((_, partIndex) => saved.passed[partIndex] === true),
      code: parts.map((part, partIndex) => saved.code[partIndex] ?? starterFor(part)),
    },
    parts,
  );
}

export function setPartCode(state: PartNavigation, index: number, code: string): PartNavigation {
  if (index < 0 || index >= state.code.length) return state;
  const nextCode = state.code.slice();
  nextCode[index] = code;
  return { ...state, code: nextCode };
}

export function recordPass(state: PartNavigation, parts: Beat[]): PartNavigation {
  const passed = state.passed.slice();
  passed[state.index] = true;
  return refreshUnlock({ ...state, passed }, parts);
}

export function goBack(state: PartNavigation): PartNavigation {
  if (!canGoBack(state)) return state;
  return { ...state, index: state.index - 1 };
}

export function goForward(state: PartNavigation, parts: Beat[]): PartNavigation {
  if (!canGoForward(state, parts.length)) return state;
  return refreshUnlock({ ...state, index: state.index + 1 }, parts);
}

/**
 * A lesson the teacher marked complete: every part counts as passed and every part is open, so the student can go
 * Forward to the end and on. The part on screen and the code typed so far stay as they are.
 */
export function completeNavigation(state: PartNavigation, parts: Beat[]): PartNavigation {
  return { ...state, passed: parts.map(() => true), unlocked: Math.max(parts.length - 1, 0) };
}

/**
 * What a student passed and opened themselves in a lesson, kept apart from what a teacher's mark opened. The Player
 * keeps this while a mark has opened the lesson on screen, so the mark never ends up in the student's own save.
 */
export type EarnedParts = { passed: boolean[]; unlocked: number };

export function earnedParts(state: PartNavigation): EarnedParts {
  return { passed: state.passed.slice(), unlocked: state.unlocked };
}

/** The student passed part `index` themselves (it may be a part only the mark opened: passing it is their work). */
export function recordEarnedPass(earned: EarnedParts, index: number, parts: Beat[]): EarnedParts {
  const passed = parts.map((_, partIndex) => partIndex === index || earned.passed[partIndex] === true);
  const next = refreshUnlock({ index, unlocked: earned.unlocked, passed, code: [] }, parts);
  return { passed: next.passed, unlocked: next.unlocked };
}

/**
 * The lesson as the student got through it without the mark: their own passes, the parts those open, and the
 * furthest part the class was told about (`frontier`: a part they ran code on counts). The code is what is on
 * screen. A part on screen past all that (reached only through the mark) is replaced by the furthest part they
 * reached, because that is the place this lesson's save and the class should know.
 */
export function earnedNavigation(
  shown: PartNavigation,
  earned: EarnedParts,
  frontier: number,
  parts: Beat[],
): PartNavigation {
  const last = Math.max(parts.length - 1, 0);
  const passed = parts.map((_, index) => earned.passed[index] === true);
  const start = Math.min(Math.max(earned.unlocked, frontier, 0), last);
  const reached = refreshUnlock({ index: 0, unlocked: start, passed, code: [] }, parts).unlocked;
  return {
    index: Math.min(Math.max(shown.index, 0), reached),
    unlocked: reached,
    passed,
    code: shown.code.slice(),
  };
}

/** True when the student can move on from part `index` on their own: they reached it and it is open or passed. */
export function ownsPart(state: PartNavigation, index: number, parts: Beat[]): boolean {
  const part = parts[index];
  if (!part || index > state.unlocked) return false;
  return !requiresPass(part) || state.passed[index] === true;
}

/**
 * True when the student can move on from the part on screen on their own. `earned` is what they did themselves
 * while a mark has opened the lesson (null when no mark opened it: then all of it is theirs).
 */
export function ownsShownPart(
  shown: PartNavigation,
  earned: EarnedParts | null,
  frontier: number,
  parts: Beat[],
): boolean {
  if (!earned) return true;
  return ownsPart(earnedNavigation(shown, earned, frontier, parts), shown.index, parts);
}
