/**
 * Joining two copies of a student's Intro to Python progress: the one in this browser and the one saved to the
 * class. A student may play on a school laptop and at home, so neither copy is simply newer. The merge keeps every
 * win from both (a checkpoint passed anywhere stays passed) and keeps this browser's code and choices, because that
 * is what is on the student's screen.
 */
import type { CourseProgress, ExerciseProgress, QuizProgress, ReadinessProgress } from "../course/contracts";
import { emptyProgress, normalizeProgress } from "../course/progress";

function union(left: readonly string[] | undefined, right: readonly string[] | undefined): string[] | undefined {
  if (!left && !right) return undefined;
  return [...new Set([...(left ?? []), ...(right ?? [])])];
}

function maxDefined(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return Math.max(left, right);
}

function minDefined(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return Math.min(left, right);
}

function anyTrue(left: boolean | undefined, right: boolean | undefined): boolean | undefined {
  if (left === undefined && right === undefined) return undefined;
  return left === true || right === true;
}

function mergeCounts(left: Record<string, number>, right: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = { ...right };
  for (const [key, value] of Object.entries(left)) out[key] = Math.max(value, out[key] ?? 0);
  return out;
}

function mergeExercise(local: ExerciseProgress, remote: ExerciseProgress): ExerciseProgress {
  const out: ExerciseProgress = {
    ...remote,
    ...local,
    passed: union(local.passed, remote.passed) ?? [],
    done: local.done || remote.done,
    hintsUsed: mergeCounts(local.hintsUsed, remote.hintsUsed),
    failedRuns: Math.max(local.failedRuns, remote.failedRuns),
  };
  const code = local.code ?? remote.code;
  if (code !== undefined) out.code = code;
  const firstSeenAt = minDefined(local.firstSeenAt, remote.firstSeenAt);
  if (firstSeenAt !== undefined) out.firstSeenAt = firstSeenAt;
  const activeMs = maxDefined(local.activeMs, remote.activeMs);
  if (activeMs !== undefined) out.activeMs = activeMs;
  for (const field of ["solutionShown", "bonusDone", "doneWithCompare"] as const) {
    const value = anyTrue(local[field], remote[field]);
    if (value !== undefined) out[field] = value;
  }
  // "Copied Mar'tu's version" belongs to the code it came with.
  if (local.code !== undefined) {
    if (local.copiedSolution !== undefined) out.copiedSolution = local.copiedSolution;
    else delete out.copiedSolution;
  } else if (remote.copiedSolution !== undefined) {
    out.copiedSolution = remote.copiedSolution;
  }
  const predicted = local.predicted ?? remote.predicted;
  if (predicted !== undefined) out.predicted = predicted;
  return out;
}

function mergeQuiz(local: QuizProgress, remote: QuizProgress): QuizProgress {
  const out: QuizProgress = {
    ...remote,
    ...local,
    best: Math.max(local.best, remote.best),
    attempts: Math.max(local.attempts, remote.attempts),
  };
  const lastAnswers = local.lastAnswers ?? remote.lastAnswers;
  if (lastAnswers) out.lastAnswers = lastAnswers;
  const right = union(local.right, remote.right);
  if (right) out.right = right;
  const explained = union(local.explained, remote.explained);
  if (explained) out.explained = explained;
  if (local.ownWords || remote.ownWords) out.ownWords = { ...remote.ownWords, ...local.ownWords };
  return out;
}

function mergeReadiness(local: ReadinessProgress, remote: ReadinessProgress): ReadinessProgress {
  const out: ReadinessProgress = {};
  const coreDoneAt = minDefined(local.coreDoneAt, remote.coreDoneAt);
  if (coreDoneAt !== undefined) out.coreDoneAt = coreDoneAt;
  if (local.recheckOpen || remote.recheckOpen) out.recheckOpen = true;
  return out;
}

function mergeRecords<T>(
  local: Record<string, T>,
  remote: Record<string, T>,
  merge: (left: T, right: T) => T,
): Record<string, T> {
  const out: Record<string, T> = { ...remote };
  for (const [key, value] of Object.entries(local)) {
    out[key] = key in remote ? merge(value, remote[key]) : value;
  }
  return out;
}

/** This browser's progress joined with the class copy. Never loses a pass, a read mark or a test-out. */
export function mergeCourseProgress(localValue: unknown, remoteValue: unknown): CourseProgress {
  const local = normalizeProgress(localValue);
  const remote = normalizeProgress(remoteValue);
  const merged: CourseProgress = {
    ...emptyProgress(),
    exercises: mergeRecords(local.exercises, remote.exercises, mergeExercise),
    quizzes: mergeRecords(local.quizzes, remote.quizzes, mergeQuiz),
    read: { ...remote.read, ...local.read },
    testedOut: { ...remote.testedOut, ...local.testedOut },
    settings: { ...remote.settings, ...local.settings },
  };
  if (local.readiness || remote.readiness) {
    merged.readiness = mergeRecords(local.readiness ?? {}, remote.readiness ?? {}, mergeReadiness);
  }
  return normalizeProgress(merged);
}

/**
 * True when two copies of the progress hold the same things. A merge can list exercises in a different order than
 * either copy did, and that alone is no change worth saving or reloading for.
 */
export function sameCourseProgress(left: CourseProgress, right: CourseProgress): boolean {
  return orderedText(left) === orderedText(right);
}

function orderedText(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

/** True when the progress holds nothing a student did (a fresh browser). */
export function isEmptyCourseProgress(progress: CourseProgress): boolean {
  return (
    Object.keys(progress.exercises).length === 0 &&
    Object.keys(progress.quizzes).length === 0 &&
    Object.keys(progress.read).length === 0 &&
    Object.keys(progress.testedOut).length === 0
  );
}

export type CourseSummary = {
  exercisesDone: number;
  exercisesStarted: number;
  quizzesTaken: number;
  unitsTestedOut: number;
  activeMinutes: number;
};

/** Small numbers saved beside the full progress, so the teacher's table can sort without opening it. */
export function summarizeCourse(progress: CourseProgress): CourseSummary {
  const exercises = Object.values(progress.exercises);
  const activeMs = exercises.reduce((sum, exercise) => sum + (exercise.activeMs ?? 0), 0);
  return {
    exercisesDone: exercises.filter((exercise) => exercise.done).length,
    exercisesStarted: exercises.length,
    quizzesTaken: Object.keys(progress.quizzes).length,
    unitsTestedOut: Object.keys(progress.testedOut).length,
    activeMinutes: Math.round(activeMs / 60000),
  };
}
