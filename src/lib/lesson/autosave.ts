import type { KeyValueStorage } from "../classroom/local-store";
import { navigationFromSave, type PartNavigation } from "./navigation";
import { starterFor } from "./progression";
import { parseSave, saveKey, type PlaySave } from "./save-format";
import type { Lesson } from "./schema";

// The save format and positions live in small modules of their own, so the class sign-in can read saves on every
// page. They are re-exported here, so the Player and older imports keep working.
export { parseSave, playSaveSchema, saveKey, type PlaySave } from "./save-format";
export { isAhead, type PlayPosition } from "./position";

export type RestoredPlay = {
  lessonIndex: number;
  nav: PartNavigation;
  completed: boolean;
  frontier: number;
};

function clampIndex(index: number, count: number): number {
  return Math.min(Math.max(index, 0), Math.max(count - 1, 0));
}

export function saveFrom(input: {
  moduleId: string;
  lesson: Lesson;
  nav: PartNavigation;
  completed: boolean;
  frontier: number;
  savedAt?: string;
}): PlaySave {
  const { lesson, nav } = input;
  const beats = lesson.beats;
  const idAt = (index: number) => beats[clampIndex(index, beats.length)]?.id ?? "";
  const code: Record<string, string> = {};
  beats.forEach((beat, index) => {
    const source = nav.code[index];
    // Untouched parts are left out, so a fixed starter in the lesson still reaches the student.
    if (typeof source === "string" && source !== starterFor(beat)) code[beat.id] = source;
  });
  return {
    version: 1,
    moduleId: input.moduleId,
    lessonId: lesson.id,
    beatId: idAt(nav.index),
    reachedBeatId: idAt(Math.max(nav.unlocked, nav.index)),
    frontierBeatId: idAt(input.frontier),
    completed: input.completed,
    passed: beats.filter((_, index) => nav.passed[index] === true).map((beat) => beat.id),
    code,
    savedAt: input.savedAt ?? new Date().toISOString(),
  };
}

export function restoreSave(save: PlaySave, lessons: Lesson[]): RestoredPlay | null {
  const lessonIndex = lessons.findIndex((lesson) => lesson.id === save.lessonId);
  if (lessonIndex < 0) return null;
  const beats = lessons[lessonIndex].beats;
  const find = (id: string) => beats.findIndex((beat) => beat.id === id);
  const reachedIndex = find(save.reachedBeatId);
  let index = find(save.beatId);
  if (index < 0) index = reachedIndex;
  if (index < 0) return null;
  const frontierIndex = find(save.frontierBeatId);
  const nav = navigationFromSave(beats, {
    index,
    reached: Math.max(reachedIndex, index),
    passed: beats.map((beat) => save.passed.includes(beat.id)),
    code: beats.map((beat) => save.code[beat.id]),
  });
  return {
    lessonIndex,
    nav,
    completed: save.completed,
    frontier: frontierIndex >= 0 ? frontierIndex : index,
  };
}

export function readSave(storage: KeyValueStorage, moduleId: string): PlaySave | null {
  try {
    return parseSave(storage.getItem(saveKey(moduleId)), moduleId);
  } catch {
    return null;
  }
}

/**
 * A save without the time it was made. Two saves with the same signature hold the same play, so a tab whose play
 * didn't change (only a teacher's mark came or went) can leave the browser's save alone: another tab may have
 * written newer work since.
 */
export function saveSignature(save: PlaySave): string {
  const { savedAt: _savedAt, ...play } = save;
  return JSON.stringify(play);
}

export function writeSave(storage: KeyValueStorage, save: PlaySave): boolean {
  try {
    storage.setItem(saveKey(save.moduleId), JSON.stringify(save));
    return true;
  } catch {
    return false;
  }
}

/**
 * Writes the save, unless it holds the same play as `lastWritten` (the signature of the save this tab last wrote or
 * opened). That save is already on this computer, so it is left alone: its time stays when the student last did
 * something, and another tab may have saved newer work since. Either way the play is saved. Returns the signature
 * this tab has now written, or null when the browser would not save it.
 */
export function writeChangedSave(storage: KeyValueStorage | null, save: PlaySave, lastWritten: string): string | null {
  const signature = saveSignature(save);
  if (signature === lastWritten) return signature;
  return storage !== null && writeSave(storage, save) ? signature : null;
}

export function browserStorage(): KeyValueStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
