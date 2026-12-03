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
 * Whether the Player opens the class's place for a module instead of the place on screen, when the class learns who
 * the student is (sign-in, or joining a class). The class wins when it is further along. At the same place, the
 * screen wins when it holds the student's own play (`screenHasPlay`: a save this browser opened, or work done on this
 * page): it has the code of every part, and the class's row has the code of one part only, so opening the row would
 * put every other part back to its starting code. A screen with nothing of the student's on it opens the row when
 * the row brings code typed there somewhere else.
 */
export function classPlaceWins(
  local: CampaignPosition | null,
  row: CampaignPosition | null,
  lessons: ReadonlyArray<LessonOutline>,
  screenHasPlay: boolean,
): boolean {
  if (!row) return false;
  if (!local || isAhead(row, local, lessons)) return true;
  if (isAhead(local, row, lessons)) return false;
  return !screenHasPlay && row.latestCode !== local.latestCode;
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

/* ------------------------------------------------------------------------------------------------ */
/* Teacher marks                                                                                     */
/* ------------------------------------------------------------------------------------------------ */

/** Where a teacher's marks put a student: the last part of a lesson, finished. */
export type TeacherFloor = { lessonId: string; beatId: string; status: "completed" };

/**
 * One module's lessons that a teacher marked, read from the student's campaign marks: the key "module" marks the
 * whole module, "module/lesson" one lesson. Only the keys matter here; what a mark holds is for showing.
 */
export function markedLessons(
  moduleId: string,
  marks: Readonly<Record<string, unknown>>,
): { lessonIds: Set<string>; moduleMarked: boolean } {
  const prefix = `${moduleId}/`;
  const lessonIds = new Set<string>();
  let moduleMarked = false;
  for (const key of Object.keys(marks)) {
    if (key === moduleId) moduleMarked = true;
    else if (key.startsWith(prefix) && key.length > prefix.length) lessonIds.add(key.slice(prefix.length));
  }
  return { lessonIds, moduleMarked };
}

/**
 * The furthest place a teacher's marks put a student: the end of the furthest marked lesson, finished. Lessons are
 * done in order, so a marked lesson counts the ones before it as done too, and a module mark counts every lesson.
 * Marks on lessons that aren't in `lessons` (not published, or gone) are ignored. Null when nothing here is marked.
 */
export function teacherFloor(
  lessons: ReadonlyArray<LessonOutline>,
  markedLessonIds: ReadonlySet<string> | ReadonlyArray<string>,
  moduleMarked = false,
): TeacherFloor | null {
  const marked = new Set(markedLessonIds);
  for (let index = lessons.length - 1; index >= 0; index -= 1) {
    const lesson = lessons[index];
    const last = lesson.beats[lesson.beats.length - 1];
    // A lesson with no parts has no place to stand on.
    if (!last) continue;
    if (moduleMarked || marked.has(lesson.id)) return { lessonId: lesson.id, beatId: last.id, status: "completed" };
  }
  return null;
}

/**
 * A class row with the teacher's floor under it: the floor when the row is behind it (or there is no row), else the
 * row itself, unchanged. So `withTeacherFloor(row, …) !== row` says the marks moved it. The row's code stays: it is
 * still the last code the student typed.
 */
export function withTeacherFloor<Row extends CampaignPosition>(
  row: Row | null | undefined,
  floor: TeacherFloor | null,
  lessons: ReadonlyArray<LessonOutline>,
): Row | CampaignPosition | null {
  if (!floor) return row ?? null;
  if (row && !isAhead(floor, row, lessons)) return row;
  return { ...floor, latestCode: row?.latestCode ?? "" };
}

/**
 * What the Player does with a floor, given the lesson on screen:
 * - "none": nothing is marked, or the student is past the marked lesson, or finished it themselves;
 * - "complete": the lesson on screen is the marked one, so it opens up in place (the student keeps their part);
 * - "open": a later lesson is marked, so the lesson after it opens at its start, or, when the marked lesson is the
 *   last one, that lesson opens at its end.
 */
export type FloorMove =
  | { kind: "none" }
  | { kind: "complete" }
  | { kind: "open"; lessonIndex: number; atEnd: boolean };

export function floorMove(
  lessons: ReadonlyArray<LessonOutline>,
  floor: TeacherFloor | null,
  lessonIdOnScreen: string,
  finishedOnScreen: boolean,
): FloorMove {
  if (!floor) return { kind: "none" };
  const marked = lessons.findIndex((lesson) => lesson.id === floor.lessonId);
  const screen = lessons.findIndex((lesson) => lesson.id === lessonIdOnScreen);
  if (marked < 0 || screen < 0 || screen > marked) return { kind: "none" };
  if (screen === marked) return finishedOnScreen ? { kind: "none" } : { kind: "complete" };
  return marked + 1 < lessons.length
    ? { kind: "open", lessonIndex: marked + 1, atEnd: false }
    : { kind: "open", lessonIndex: marked, atEnd: true };
}

/**
 * What the Player takes back when the teacher's marks change (an Undo, or the furthest mark is now an earlier
 * lesson). A floor on a lesson still counts the lessons before it as done.
 * - "restore": a mark moved the student on past lesson `heldBy`, and it isn't counted as done any more: the place
 *   the student got to themselves opens again;
 * - "close": a mark opened lesson `openedLessonId` on screen, and it isn't counted as done any more: it locks back
 *   to what the student passed and opened themselves;
 * - "none": everything a mark opened is still marked.
 * After that the Player works out the floor's move (floorMove) from wherever the student is then.
 */
export function markTakenBack(
  lessons: ReadonlyArray<LessonOutline>,
  floor: TeacherFloor | null,
  opened: { heldBy?: string; openedLessonId?: string },
): "none" | "restore" | "close" {
  const marked = floor ? lessons.findIndex((lesson) => lesson.id === floor.lessonId) : -1;
  const unmarked = (lessonId: string | undefined) =>
    lessonId !== undefined && marked < lessons.findIndex((lesson) => lesson.id === lessonId);
  if (unmarked(opened.heldBy)) return "restore";
  if (unmarked(opened.openedLessonId)) return "close";
  return "none";
}
