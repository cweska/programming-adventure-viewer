/**
 * Where a student is in a campaign module, worked out from a save or a class row. Types only, no imports, so the
 * class sign-in (which runs on every page) can read a module's save without the Player or the lessons.
 *
 * The Player works out its own place with these same functions (positionFromSave on saveFrom), so the sign-in and
 * the Player always agree on how far a student got.
 */
import type { PlaySave } from "./save-format";

export type PlayPosition = {
  lessonId: string;
  beatId: string;
  status?: "in_progress" | "completed";
  completed?: boolean;
};

/** All a position needs from a lesson. A full Lesson fits, and so does the outline the layout sends. */
export type LessonOutline = { id: string; title?: string; beats: ReadonlyArray<{ id: string }> };

/** A place the class is told about: the part, whether the lesson is finished, and the code typed there. */
export type CampaignPosition = {
  lessonId: string;
  beatId: string;
  status: "in_progress" | "completed";
  latestCode: string;
};

/** One module as the layout sends it to every page: published lessons only, part ids only. */
export type CampaignModuleOutline = {
  id: string;
  title: string;
  lessons: { id: string; title: string; beats: string[] }[];
};

/** The part of a save a position is worked out from. */
export type SavedPlay = Pick<
  PlaySave,
  "lessonId" | "beatId" | "reachedBeatId" | "frontierBeatId" | "completed" | "passed" | "code"
>;

/** The lessons of a module outline, in the shape the functions below take. */
export function outlineLessons(module: CampaignModuleOutline): LessonOutline[] {
  return module.lessons.map((lesson) => ({
    id: lesson.id,
    title: lesson.title,
    beats: lesson.beats.map((id) => ({ id })),
  }));
}

/** [lesson, part, finished] for comparing positions, or null when the position is no longer in the module. */
export function rank(position: PlayPosition, lessons: ReadonlyArray<LessonOutline>): [number, number, number] | null {
  const lessonIndex = lessons.findIndex((lesson) => lesson.id === position.lessonId);
  if (lessonIndex < 0) return null;
  const beatIndex = lessons[lessonIndex].beats.findIndex((beat) => beat.id === position.beatId);
  if (beatIndex < 0) return null;
  const completed = position.completed === true || position.status === "completed";
  return [lessonIndex, beatIndex, completed ? 1 : 0];
}

// True when `ahead` is further through the module than `behind`. A position that is no longer in the
// module is never ahead, and anything that is still in the module is ahead of one that is not.
export function isAhead(ahead: PlayPosition, behind: PlayPosition, lessons: ReadonlyArray<LessonOutline>): boolean {
  const left = rank(ahead, lessons);
  if (!left) return false;
  const right = rank(behind, lessons);
  if (!right) return true;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index];
  }
  return false;
}

/** The first part of the first lesson: where every student starts. */
export function startOf(lessons: ReadonlyArray<LessonOutline>): PlayPosition | null {
  const first = lessons[0];
  const part = first?.beats[0];
  return first && part ? { lessonId: first.id, beatId: part.id } : null;
}

/**
 * The place a save stands for, the same way the Player finds it after restoring the save: the open part or the
 * furthest part saved to the class, whichever is later. Going Forward through story parts doesn't tell the class,
 * so `reachedBeatId` is not the place. Null when the save's lesson or part is no longer in the module.
 */
export function positionFromSave(save: SavedPlay, lessons: ReadonlyArray<LessonOutline>): CampaignPosition | null {
  const lesson = lessons.find((item) => item.id === save.lessonId);
  if (!lesson || lesson.beats.length === 0) return null;
  const find = (id: string) => lesson.beats.findIndex((beat) => beat.id === id);
  let index = find(save.beatId);
  if (index < 0) index = find(save.reachedBeatId);
  if (index < 0) return null;
  const frontier = find(save.frontierBeatId);
  const at = Math.min(Math.max(index, frontier >= 0 ? frontier : index), lesson.beats.length - 1);
  const beatId = lesson.beats[at].id;
  return {
    lessonId: lesson.id,
    beatId,
    status: save.completed ? "completed" : "in_progress",
    // Empty when the student didn't type there: the class then shows the part's own starting code.
    latestCode: save.code[beatId] ?? "",
  };
}

/**
 * True when the class should hear about this place: it is ahead of what the class has, or of the start when the
 * class has nothing. A save still at the start (every module opened once has one) is never sent.
 */
export function shouldReport(
  local: PlayPosition | null,
  saved: PlayPosition | null,
  lessons: ReadonlyArray<LessonOutline>,
): boolean {
  if (!local) return false;
  const known = saved ?? startOf(lessons);
  return !known || isAhead(local, known, lessons);
}

/**
 * True when a save holds something the student did: a place past the start, a finished lesson, a passed part, or
 * code they typed. Opening a module saves it at the start, and that alone isn't work. A save for a lesson that
 * isn't in the module any more isn't work either (nothing could show it).
 */
export function saveHasWork(save: SavedPlay, lessons: ReadonlyArray<LessonOutline>): boolean {
  const position = positionFromSave(save, lessons);
  if (!position) return false;
  if (position.status === "completed") return true;
  const start = startOf(lessons);
  if (start && isAhead(position, start, lessons)) return true;
  const lesson = lessons.find((item) => item.id === save.lessonId);
  const inLesson = (id: string) => lesson?.beats.some((beat) => beat.id === id) === true;
  return save.passed.some(inLesson) || Object.keys(save.code).some(inLesson);
}
