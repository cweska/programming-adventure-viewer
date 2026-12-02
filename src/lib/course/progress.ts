/**
 * Intro to Python progress, saved in this browser under localStorage "intro-python:v1"
 * (shape: CourseProgress in contracts.ts). Client-safe and SSR-safe: nothing touches `window` at import.
 *
 *  - Reading tolerates a missing, corrupt or blocked store: bad fields are dropped one by one, and when
 *    storage cannot be used at all the progress lives in memory for this visit.
 *  - Writes go to listeners at once and to storage after a short debounce (code autosaves on every
 *    keystroke), and are flushed when the tab is hidden or closed.
 *  - useCourseProgress() reads the store with useSyncExternalStore. The server render (and the first
 *    client render while hydrating) sees empty progress, so pages never mismatch.
 *  - Everything is keyed by id, so editing content never breaks a save. Status is derived, never stored.
 *  - A teacher's marks (marks.ts) are never stored here either. The status functions take them as a last, optional
 *    argument, for what the student sees. Whatever saves (a tested-out unit, the Readiness date) leaves them out.
 */
import { useSyncExternalStore } from "react";
import { browserStorageFrozen } from "../browser-freeze";
import type {
  CourseProgress,
  CourseSettings,
  ExerciseProgress,
  ItemStatus,
  QuizProgress,
  ReadinessProgress,
} from "./contracts";
import { itemMark, markedById, markPath, NO_MARKS, taskMark, type CourseMarks } from "./marks";
import { readinessNextUp, readinessPlan, readinessStatus, type ReadinessPlan } from "./readiness";
import type { Item } from "./schema";

export const PROGRESS_KEY = "intro-python:v1";

/** How long writes wait before going to localStorage (ms). */
export const SAVE_DEBOUNCE_MS = 300;

/* ------------------------------------------------------------------------------------------------ */
/* Outline types: what progress maths needs to know about items (full Items fit these too)           */
/* ------------------------------------------------------------------------------------------------ */

export type ProgressItem = {
  id: string;
  kind: Item["kind"];
  optional: boolean;
  title?: string;
  summary?: string;
  minutes?: number;
  /** Lessons, test-outs and articles: their exercise ids. Projects and challenges have none. */
  exercises?: readonly { id: string; title?: string }[];
  /** A test-out form that also needs this many of its questions (the quiz `<id>-questions`) right. */
  questionsToPass?: number;
  /** A quiz: how many questions it has (a Quick Check's questions are scored against questionsToPass). */
  questionCount?: number;
  /** A quiz in a readiness unit: its question ids, in order (readiness.ts pairs twins by position). */
  questionIds?: readonly string[];
};

export type ProgressUnit = {
  id: string;
  order: number;
  title: string;
  subtitle?: string;
  published: boolean;
  items: ProgressItem[];
};

/* ------------------------------------------------------------------------------------------------ */
/* Shape and repair                                                                                  */
/* ------------------------------------------------------------------------------------------------ */

export function emptyProgress(): CourseProgress {
  return { version: 1, exercises: {}, quizzes: {}, read: {}, testedOut: {}, settings: {} };
}

export function emptyExercise(): ExerciseProgress {
  return { passed: [], done: false, hintsUsed: {}, failedRuns: 0 };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function cleanExercise(value: unknown): ExerciseProgress | null {
  if (!isRecord(value)) return null;
  // Keep fields this file does not know about (a newer player may add some).
  const out: ExerciseProgress & Record<string, unknown> = { ...value, ...emptyExercise() };
  if (typeof value.code === "string") out.code = value.code;
  else delete out.code;
  out.passed = Array.isArray(value.passed)
    ? [...new Set(value.passed.filter((id): id is string => typeof id === "string"))]
    : [];
  out.done = value.done === true;
  out.hintsUsed = {};
  if (isRecord(value.hintsUsed)) {
    for (const [id, rungs] of Object.entries(value.hintsUsed)) {
      const count = finiteNumber(rungs);
      if (count !== undefined && count >= 0) out.hintsUsed[id] = Math.floor(count);
    }
  }
  out.failedRuns = Math.max(0, Math.floor(finiteNumber(value.failedRuns) ?? 0));
  for (const field of ["firstSeenAt", "activeMs"] as const) {
    const number = finiteNumber(value[field]);
    if (number !== undefined && number >= 0) out[field] = number;
    else delete out[field];
  }
  for (const field of ["solutionShown", "copiedSolution", "bonusDone", "doneWithCompare"] as const) {
    if (typeof value[field] === "boolean") out[field] = value[field] as boolean;
    else delete out[field];
  }
  // Predict before Run: a choice index, or -1 for skipped.
  const predicted = finiteNumber(value.predicted);
  if (predicted !== undefined && Number.isInteger(predicted) && predicted >= -1) out.predicted = predicted;
  else delete out.predicted;
  return out;
}

function cleanQuiz(value: unknown): QuizProgress | null {
  if (!isRecord(value)) return null;
  const best = finiteNumber(value.best);
  const attempts = finiteNumber(value.attempts);
  if (best === undefined || attempts === undefined) return null;
  const out: QuizProgress = {
    best: Math.min(100, Math.max(0, best)),
    attempts: Math.max(0, Math.floor(attempts)),
  };
  if (isRecord(value.lastAnswers)) {
    const answers: Record<string, string> = {};
    for (const [id, answer] of Object.entries(value.lastAnswers)) {
      if (typeof answer === "string") answers[id] = answer;
    }
    out.lastAnswers = answers;
  }
  for (const field of ["right", "explained"] as const) {
    const ids = value[field];
    if (Array.isArray(ids)) out[field] = [...new Set(ids.filter((id): id is string => typeof id === "string"))];
  }
  if (isRecord(value.ownWords)) {
    const words: Record<string, string> = {};
    for (const [id, text] of Object.entries(value.ownWords)) if (typeof text === "string") words[id] = text.slice(0, 2000);
    out.ownWords = words;
  }
  return out;
}

function cleanReadiness(value: unknown): Record<string, ReadinessProgress> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, ReadinessProgress> = {};
  for (const [unitId, entry] of Object.entries(value)) {
    if (!isRecord(entry)) continue;
    const clean: ReadinessProgress = {};
    const at = finiteNumber(entry.coreDoneAt);
    if (at !== undefined && at >= 0) clean.coreDoneAt = at;
    if (entry.recheckOpen === true) clean.recheckOpen = true;
    out[unitId] = clean;
  }
  return out;
}

function cleanFlags(value: unknown): Record<string, true> {
  const out: Record<string, true> = {};
  if (isRecord(value)) {
    for (const [key, flag] of Object.entries(value)) if (flag === true) out[key] = true;
  }
  return out;
}

export type CoursePreset = NonNullable<CourseSettings["preset"]>;

function isPreset(value: unknown): value is CoursePreset {
  return value === "more" || value === "short";
}

/**
 * Settings, with the old "Fewer words" switch (`light`) moved to the preset it became: light=true is
 * "Keep it short". `light` is kept in step with the preset so code that still reads it keeps working.
 */
function cleanSettings(value: unknown): CourseSettings {
  const out: CourseSettings = {};
  if (isRecord(value)) {
    if (isPreset(value.preset)) out.preset = value.preset;
    else if (value.light === true) out.preset = "short";
    if (out.preset) out.light = out.preset === "short";
    else if (typeof value.light === "boolean") out.light = value.light;
    if (typeof value.readAloud === "boolean") out.readAloud = value.readAloud;
  }
  return out;
}

/** The student's support preset (curriculum §2.3): "more" ("Show me more", the default) or "short". */
export function coursePreset(settings: CourseSettings | undefined): CoursePreset {
  if (isPreset(settings?.preset)) return settings.preset;
  return settings?.light === true ? "short" : "more";
}

/**
 * Whether to ask the one-time "Have you typed code before?" question: no preset chosen yet and nothing done
 * yet in this browser. Answering or skipping it sets a preset, so it is never asked twice.
 */
export function needsPlacement(progress: CourseProgress): boolean {
  const { settings } = progress;
  if (isPreset(settings.preset) || typeof settings.light === "boolean") return false;
  return (
    Object.keys(progress.exercises).length === 0 &&
    Object.keys(progress.quizzes).length === 0 &&
    Object.keys(progress.read).length === 0 &&
    Object.keys(progress.testedOut).length === 0
  );
}

/** The placement answers (curriculum §2.3). Every answer starts on "Show me more"; "yes" is offered the Quick Check. */
export type PlacementAnswer = "no" | "a-little" | "yes" | "skip";

/**
 * Self-report can only add support (curriculum §2.3, C1): "yes" also starts on "Show me more" and is offered
 * the Quick Check instead. Support fades only on performance; the student can still switch any time.
 */
const PRESET_FOR_ANSWER: Record<PlacementAnswer, CoursePreset> = { no: "more", "a-little": "more", yes: "more", skip: "more" };

export function presetForAnswer(answer: PlacementAnswer): CoursePreset {
  return PRESET_FOR_ANSWER[answer] ?? "more";
}

/** Repair any value into a valid CourseProgress, keeping every part that is still good. */
export function normalizeProgress(value: unknown): CourseProgress {
  if (!isRecord(value) || value.version !== 1) return emptyProgress();
  const progress = emptyProgress();
  if (isRecord(value.exercises)) {
    for (const [key, entry] of Object.entries(value.exercises)) {
      const exercise = cleanExercise(entry);
      if (exercise) progress.exercises[key] = exercise;
    }
  }
  if (isRecord(value.quizzes)) {
    for (const [key, entry] of Object.entries(value.quizzes)) {
      const quiz = cleanQuiz(entry);
      if (quiz) progress.quizzes[key] = quiz;
    }
  }
  progress.read = cleanFlags(value.read);
  progress.testedOut = cleanFlags(value.testedOut);
  progress.settings = cleanSettings(value.settings);
  const readiness = cleanReadiness(value.readiness);
  if (readiness) progress.readiness = readiness;
  return progress;
}

/** Parse saved text. Missing or corrupt text gives empty progress; it never throws. */
export function parseProgress(text: string | null | undefined): CourseProgress {
  if (!text) return emptyProgress();
  try {
    return normalizeProgress(JSON.parse(text));
  } catch {
    return emptyProgress();
  }
}

/* ------------------------------------------------------------------------------------------------ */
/* Storage                                                                                           */
/* ------------------------------------------------------------------------------------------------ */

export type ProgressStorage = Pick<Storage, "getItem" | "setItem">;

/** window.localStorage, or null when there is none or the browser blocks it. Never throws. */
export function browserProgressStorage(): ProgressStorage | null {
  try {
    if (typeof window === "undefined") return null;
    const storage = window.localStorage;
    if (!storage) return null;
    const probe = `${PROGRESS_KEY}:probe`;
    storage.setItem(probe, "1");
    storage.removeItem(probe);
    return storage;
  } catch {
    return null;
  }
}

export function loadProgress(storage: ProgressStorage | null): CourseProgress {
  if (!storage) return emptyProgress();
  try {
    return parseProgress(storage.getItem(PROGRESS_KEY));
  } catch {
    return emptyProgress();
  }
}

/** Write progress. Returns false when the browser would not save it (blocked or full storage). */
export function saveProgress(storage: ProgressStorage | null, progress: CourseProgress): boolean {
  if (!storage) return false;
  try {
    storage.setItem(PROGRESS_KEY, JSON.stringify(progress));
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------------------------------------ */
/* Pure updates (each returns new objects, so React sees the change)                                 */
/* ------------------------------------------------------------------------------------------------ */

export type ProgressUpdate = (progress: CourseProgress) => CourseProgress;

export function withExercise(key: string, fn: (previous: ExerciseProgress) => ExerciseProgress): ProgressUpdate {
  return (progress) => {
    const previous = progress.exercises[key] ?? emptyExercise();
    const next = fn({ ...previous, passed: [...previous.passed], hintsUsed: { ...previous.hintsUsed } });
    return { ...progress, exercises: { ...progress.exercises, [key]: next } };
  };
}

/**
 * Count one finished attempt; keep the best percent (0 to 100). `right` (the Readiness Check) adds the question ids
 * answered right in this attempt to the ones right before.
 */
export function withQuiz(key: string, percent: number, lastAnswers?: Record<string, string>, right?: readonly string[]): ProgressUpdate {
  return (progress) => {
    const previous = progress.quizzes[key];
    const score = Math.min(100, Math.max(0, Math.round(Number.isFinite(percent) ? percent : 0)));
    const next: QuizProgress = {
      ...previous,
      best: Math.max(previous?.best ?? 0, score),
      attempts: (previous?.attempts ?? 0) + 1,
      ...(lastAnswers ? { lastAnswers: { ...lastAnswers } } : previous?.lastAnswers ? { lastAnswers: previous.lastAnswers } : {}),
      ...(right ? { right: [...new Set([...(previous?.right ?? []), ...right])] } : {}),
    };
    if (!next.lastAnswers) delete next.lastAnswers;
    return { ...progress, quizzes: { ...progress.quizzes, [key]: next } };
  };
}

/** The Readiness Check: a question's answer and explanation were shown, so a retake never shows them again. */
export function withQuizExplained(key: string, questionId: string): ProgressUpdate {
  return (progress) => {
    const previous = progress.quizzes[key] ?? { best: 0, attempts: 0 };
    if (previous.explained?.includes(questionId)) return progress;
    const next: QuizProgress = { ...previous, explained: [...(previous.explained ?? []), questionId] };
    return { ...progress, quizzes: { ...progress.quizzes, [key]: next } };
  };
}

/**
 * The Readiness Check: a question answered right, saved as soon as it is checked (a twin can be answered alone, and a
 * bell before "See my score" loses nothing). It never counts an attempt or changes the best score.
 */
export function withQuizRight(key: string, questionId: string): ProgressUpdate {
  return (progress) => {
    const previous = progress.quizzes[key] ?? { best: 0, attempts: 0 };
    if (previous.right?.includes(questionId)) return progress;
    const next: QuizProgress = { ...previous, right: [...(previous.right ?? []), questionId] };
    return { ...progress, quizzes: { ...progress.quizzes, [key]: next } };
  };
}

/** The Readiness Check's "Explain a line you wrote": the student's own words first, kept for them, never graded. */
export function withOwnWords(key: string, questionId: string, text: string): ProgressUpdate {
  return (progress) => {
    const previous = progress.quizzes[key] ?? { best: 0, attempts: 0 };
    const next: QuizProgress = { ...previous, ownWords: { ...previous.ownWords, [questionId]: text.slice(0, 2000) } };
    return { ...progress, quizzes: { ...progress.quizzes, [key]: next } };
  };
}

/** The Readiness Check's dates and the teacher's re-check switch, for one unit. */
export function withReadiness(unitId: string, patch: ReadinessProgress): ProgressUpdate {
  return (progress) => {
    const previous = progress.readiness?.[unitId];
    const same = previous !== undefined && (Object.keys(patch) as (keyof ReadinessProgress)[]).every((field) => previous[field] === patch[field]);
    if (same) return progress;
    return { ...progress, readiness: { ...progress.readiness, [unitId]: { ...previous, ...patch } } };
  };
}

export function withRead(key: string, read = true): ProgressUpdate {
  return (progress) => {
    const next = { ...progress.read };
    if (read) next[key] = true;
    else delete next[key];
    return { ...progress, read: next };
  };
}

export function withTestedOut(unitId: string, testedOut = true): ProgressUpdate {
  return (progress) => {
    const next = { ...progress.testedOut };
    if (testedOut) next[unitId] = true;
    else delete next[unitId];
    return { ...progress, testedOut: next };
  };
}

/** Change settings. A preset also sets the legacy `light` flag to match (and an old `light` sets the preset). */
export function withSettings(patch: Partial<CourseSettings>): ProgressUpdate {
  return (progress) => {
    const next: CourseSettings = { ...progress.settings, ...patch };
    if (isPreset(patch.preset)) next.light = patch.preset === "short";
    else if (typeof patch.light === "boolean") next.preset = patch.light ? "short" : "more";
    return { ...progress, settings: next };
  };
}

/* ------------------------------------------------------------------------------------------------ */
/* The store                                                                                         */
/* ------------------------------------------------------------------------------------------------ */

export type ProgressListener = (fromOtherTab: boolean) => void;

export type ProgressStore = {
  get(): CourseProgress;
  update(fn: ProgressUpdate): CourseProgress;
  replace(progress: CourseProgress): void;
  /** `fromOtherTab` is true when the change is another tab's save, read in here (that tab sends it to the class). */
  subscribe(listener: ProgressListener): () => void;
  /** Write any pending change to storage now. */
  flush(): void;
  /** False when this browser is not saving progress (it still works for this visit). */
  saving(): boolean;
  /** Re-read storage (another tab saved). */
  reload(): void;
};

export function createProgressStore(
  getStorage: () => ProgressStorage | null,
  options: {
    debounceMs?: number;
    /** True once the page is about to reload after clearing a student's saves: nothing more is written. */
    frozen?: () => boolean;
  } = {},
): ProgressStore {
  const debounceMs = options.debounceMs ?? SAVE_DEBOUNCE_MS;
  const frozen = options.frozen ?? (() => false);
  let storage: ProgressStorage | null = null;
  let current: CourseProgress | null = null;
  let saveWorks = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;
  /** This tab's updates since its last write. Replayed on top of another tab's save, so neither is lost. */
  let pending: ProgressUpdate[] = [];
  /** The stored text this tab last read or wrote (anything else there came from another tab). */
  let synced: string | null = null;
  const listeners = new Set<ProgressListener>();

  /** The stored text, or undefined when it cannot be read. */
  function readText(): string | null | undefined {
    if (!storage) return undefined;
    try {
      return storage.getItem(PROGRESS_KEY);
    } catch {
      return undefined;
    }
  }

  function ensure(): CourseProgress {
    if (current === null) {
      storage = getStorage();
      saveWorks = storage !== null;
      const text = readText();
      current = parseProgress(text ?? null);
      synced = text ?? null;
    }
    return current;
  }

  function emit(fromOtherTab = false) {
    for (const listener of [...listeners]) listener(fromOtherTab);
  }

  /**
   * If another tab saved since this tab last synced, rebuild this tab's progress as that save plus this
   * tab's unsaved updates (in order). Returns true when the progress changed.
   */
  function rebase(): boolean {
    const text = readText();
    if (text === undefined || text === null || text === synced) return false;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return false; // never build on a broken save; this tab's copy is written over it
    }
    if (!isRecord(parsed) || parsed.version !== 1) return false;
    let merged = normalizeProgress(parsed);
    for (const fn of pending) {
      try {
        merged = fn(merged);
      } catch (error) {
        console.error("Could not replay a course progress update.", error);
      }
    }
    current = merged;
    synced = text;
    return true;
  }

  function flush() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!dirty || current === null) return;
    dirty = false;
    if (frozen()) {
      // The page is reloading after this browser's saves were cleared or moved: writing now would put them back.
      pending = [];
      return;
    }
    const changed = rebase();
    pending = [];
    if (storage) {
      try {
        const text = JSON.stringify(current);
        storage.setItem(PROGRESS_KEY, text);
        synced = text;
        saveWorks = true;
      } catch {
        saveWorks = false;
      }
    } else {
      saveWorks = false;
    }
    // This tab's own updates were announced when they were made; what is new here came from another tab.
    if (changed) emit(true);
  }

  function schedule() {
    dirty = true;
    if (debounceMs <= 0) {
      flush();
      return;
    }
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
  }

  return {
    get: ensure,
    update(fn) {
      const before = ensure();
      let next: CourseProgress;
      try {
        next = fn(before);
      } catch (error) {
        console.error("Could not update course progress.", error);
        return before;
      }
      if (next === before) return before;
      current = next;
      pending.push(fn);
      schedule();
      emit();
      return next;
    },
    replace(progress) {
      ensure();
      const replacement = normalizeProgress(progress);
      current = replacement;
      pending = [() => replacement];
      schedule();
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    flush,
    saving() {
      ensure();
      return saveWorks;
    },
    reload() {
      ensure();
      if (dirty) {
        // Keep this tab's unsaved changes, on top of what the other tab saved; they are written next.
        if (rebase()) emit(true);
        return;
      }
      const text = readText();
      if (text === undefined || text === synced) return;
      current = parseProgress(text);
      synced = text;
      emit(true);
    },
  };
}

/* ------------------------------------------------------------------------------------------------ */
/* The browser's store and its hooks                                                                 */
/* ------------------------------------------------------------------------------------------------ */

const store = createProgressStore(browserProgressStorage, { frozen: browserStorageFrozen });
const SERVER_SNAPSHOT: CourseProgress = Object.freeze(emptyProgress()) as CourseProgress;
let windowListeners = false;

function attachWindowListeners() {
  if (windowListeners || typeof window === "undefined") return;
  windowListeners = true;
  try {
    window.addEventListener("pagehide", () => store.flush());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") store.flush();
    });
    window.addEventListener("storage", (event) => {
      if (event.key === PROGRESS_KEY) store.reload();
    });
  } catch {
    // No window events: writes still happen after the debounce.
  }
}

function subscribeStore(listener: () => void): () => void {
  attachWindowListeners();
  return store.subscribe(listener);
}

function clientSnapshot(): CourseProgress {
  return store.get();
}

function serverSnapshot(): CourseProgress {
  return SERVER_SNAPSHOT;
}

/** The student's course progress. Empty during the server render and hydration, then the saved progress. */
export function useCourseProgress(): CourseProgress {
  return useSyncExternalStore(subscribeStore, clientSnapshot, serverSnapshot);
}

function noopSubscribe(): () => void {
  return () => undefined;
}

/** True once the page has hydrated and useCourseProgress() shows the real save (false on the server). */
export function useProgressReady(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}

/** The current progress outside React (e.g. in an event handler). */
export function getCourseProgress(): CourseProgress {
  return store.get();
}

/** Whether this browser is saving progress (false in private modes that block storage). */
export function progressIsSaving(): boolean {
  return store.saving();
}

export function flushCourseProgress(): void {
  store.flush();
}

/**
 * Listen for any change to the course progress outside React (class accounts sync it). The listener hears whether
 * the change came from another tab. Returns the unsubscribe.
 */
export function subscribeCourseProgress(listener: ProgressListener): () => void {
  attachWindowListeners();
  return store.subscribe(listener);
}

/** Put progress from the class copy on screen and save it in this browser. */
export function replaceCourseProgress(progress: CourseProgress): void {
  store.replace(progress);
}

/** Change one exercise's progress (key = exerciseKey(...) from schema.ts). */
export function updateExercise(key: string, fn: (previous: ExerciseProgress) => ExerciseProgress): CourseProgress {
  return store.update(withExercise(key, fn));
}

/** Record a finished quiz attempt (key = `${unitId}/${itemId}`, percent 0 to 100). */
export function recordQuiz(key: string, percent: number, lastAnswers?: Record<string, string>, right?: readonly string[]): CourseProgress {
  return store.update(withQuiz(key, percent, lastAnswers, right));
}

/** The Readiness Check: this question's answer and explanation were shown (withQuizExplained). */
export function markQuizExplained(key: string, questionId: string): CourseProgress {
  return store.update(withQuizExplained(key, questionId));
}

/** The Readiness Check: this question was answered right (withQuizRight). */
export function markQuizRight(key: string, questionId: string): CourseProgress {
  return store.update(withQuizRight(key, questionId));
}

/** The Readiness Check: the student's own words before the choices (withOwnWords). */
export function saveOwnWords(key: string, questionId: string, text: string): CourseProgress {
  return store.update(withOwnWords(key, questionId, text));
}

/** The Readiness Check: the core's date, or the teacher's re-check switch (withReadiness). */
export function markReadiness(unitId: string, patch: ReadinessProgress): CourseProgress {
  return store.update(withReadiness(unitId, patch));
}

/** Mark an article or cheatsheet as read (key = `${unitId}/${itemId}`). */
export function markRead(key: string, read = true): CourseProgress {
  return store.update(withRead(key, read));
}

/** The student passed this unit's Quick Check. */
export function markTestedOut(unitId: string, testedOut = true): CourseProgress {
  return store.update(withTestedOut(unitId, testedOut));
}

export function setSettings(patch: Partial<CourseSettings>): CourseProgress {
  return store.update(withSettings(patch));
}

/** Switch between "Show me more" and "Keep it short". */
export function setPreset(preset: CoursePreset): CourseProgress {
  return store.update(withSettings({ preset }));
}

/** The student's preset, live (the default "more" during the server render and hydration). */
export function useCoursePreset(): CoursePreset {
  return coursePreset(useCourseProgress().settings);
}

/* ------------------------------------------------------------------------------------------------ */
/* Derived status                                                                                    */
/* ------------------------------------------------------------------------------------------------ */

export function itemKey(unitId: string, itemId: string): string {
  return `${unitId}/${itemId}`;
}

function exerciseStarted(entry: ExerciseProgress | undefined): boolean {
  if (!entry) return false;
  return (
    entry.done ||
    entry.passed.length > 0 ||
    entry.failedRuns > 0 ||
    entry.code !== undefined ||
    entry.firstSeenAt !== undefined ||
    Object.keys(entry.hintsUsed).length > 0
  );
}

function exercisesStatus(
  unitId: string,
  item: ProgressItem,
  progress: CourseProgress,
  marks: CourseMarks = NO_MARKS,
): { done: boolean; started: boolean } {
  const exercises = item.exercises ?? [];
  const entries = exercises.map((exercise) => progress.exercises[`${unitId}/${item.id}/${exercise.id}`]);
  // A teacher marks single tasks of lessons only. A Quick Check's tasks are an assessment.
  const marked = exercises.map(
    (exercise) => item.kind === "lesson" && marks[markPath(unitId, item.id, exercise.id)] !== undefined,
  );
  return {
    done: exercises.length > 0 && entries.every((entry, at) => entry?.done === true || marked[at]),
    started: entries.some(exerciseStarted) || marked.some(Boolean),
  };
}

function rawStatus(
  unitId: string,
  item: ProgressItem,
  progress: CourseProgress,
  marks: CourseMarks = NO_MARKS,
): ItemStatus {
  const key = itemKey(unitId, item.id);
  switch (item.kind) {
    case "lesson": {
      const { done, started } = exercisesStatus(unitId, item, progress, marks);
      return done ? "done" : started ? "in-progress" : "not-started";
    }
    case "testout": {
      if (progress.testedOut[unitId]) return "done";
      const { done, started } = exercisesStatus(unitId, item, progress);
      return done ? "done" : started ? "in-progress" : "not-started";
    }
    case "project":
    case "challenge": {
      const entry = progress.exercises[key];
      return entry?.done ? "done" : exerciseStarted(entry) ? "in-progress" : "not-started";
    }
    case "quiz": {
      const quiz = progress.quizzes[key];
      return quiz && quiz.attempts > 0 ? "done" : "not-started";
    }
    case "article": {
      if (progress.read[key]) return "done";
      return exercisesStatus(unitId, item, progress).started ? "in-progress" : "not-started";
    }
    case "cheatsheet":
      return progress.read[key] ? "done" : "not-started";
    default:
      return "not-started";
  }
}

/**
 * An item's status. A core item in a unit the student tested out of reads "tested-out" (unless they did it
 * anyway, then "done"). With the unit's items, a readiness unit (one that holds a required test-out) never reads
 * "tested-out", and its required form is done when every task passed, in that form or a twin (readiness.ts).
 * With `marks`, an item the teacher marked (itemMark), or a lesson whose every task is done or marked, reads "done",
 * unless the student's own status is already "done" or "tested-out": what they earned is what the row says.
 */
export function itemStatus(
  unitId: string,
  item: ProgressItem,
  progress: CourseProgress,
  unitItems?: readonly ProgressItem[],
  marks: CourseMarks = NO_MARKS,
): ItemStatus {
  const plan = unitItems ? readinessPlan(unitItems) : null;
  if (plan && unitItems) {
    const status = readinessStatus(unitId, unitItems, plan, item, progress, rawStatus(unitId, item, progress, marks));
    return status !== "done" && itemMark(marks, unitId, item) ? "done" : status;
  }
  // The tested-out check reads the student's own work: a task mark never turns "tested-out" into "done".
  const earned = rawStatus(unitId, item, progress);
  if (earned !== "done" && progress.testedOut[unitId] && !item.optional && item.kind !== "testout") return "tested-out";
  if (earned === "done" || itemMark(marks, unitId, item)) return "done";
  return marks === NO_MARKS ? earned : rawStatus(unitId, item, progress, marks);
}

/** The readiness plan of a unit's items, or null for every other unit (readiness.ts). */
export function unitReadiness(items: readonly ProgressItem[]): ReadinessPlan | null {
  return readinessPlan(items);
}

/**
 * A Quick Check form's questions, when the form needs them (`questionsToPass`): the quiz `<form id>-questions`,
 * and whether its best score has that many right. Null when the form needs no questions.
 */
export function quickCheckQuestions(
  unitId: string,
  form: ProgressItem,
  items: readonly ProgressItem[],
  progress: CourseProgress,
): { quizId: string; needed: number; total: number; met: boolean } | null {
  if (form.kind !== "testout" || !form.questionsToPass) return null;
  const quizId = `${form.id}-questions`;
  const quiz = items.find((item) => item.kind === "quiz" && item.id === quizId);
  const total = quiz?.questionCount ?? 0;
  const needed = form.questionsToPass;
  // The best score is kept as a whole percent (2 of 3 is 67): compare with half a point to spare.
  const best = progress.quizzes[itemKey(unitId, quizId)]?.best ?? 0;
  const met = total > 0 && best + 0.5 >= (100 * needed) / total;
  return { quizId, needed, total, met };
}

/** A Quick Check form is passed: every task done, and its questions when it needs them. */
export function quickCheckPassed(unitId: string, form: ProgressItem, items: readonly ProgressItem[], progress: CourseProgress): boolean {
  if (form.kind !== "testout" || !exercisesStatus(unitId, form, progress).done) return false;
  const questions = quickCheckQuestions(unitId, form, items, progress);
  return questions === null || questions.met;
}

/** One page of tasks, task by task (taskRow). */
export type TaskRow = {
  /** Each task done by the student. */
  done: boolean[];
  /** Each task as the student sees it: done, or marked by the teacher (taskMark). */
  shown: boolean[];
  /** A Quick Check form passed by the student's own work (quickCheckPassed). Never because of a mark. */
  passed: boolean;
};

/**
 * A page of tasks (a lesson's exercises, or a form's tasks), for its player: `shown` is for the dots, Next and the
 * end of the page. `passed` decides what is saved (the player marks the unit tested out), so it reads the student's
 * own tasks only. A mark saved into their progress would come back at every sign-in, and Undo couldn't take it away.
 */
export function taskRow(
  unitId: string,
  item: ProgressItem,
  items: readonly ProgressItem[],
  progress: CourseProgress,
  marks: CourseMarks = NO_MARKS,
): TaskRow {
  const ids = (item.exercises ?? []).map((exercise) => exercise.id);
  const done = ids.map((id) => progress.exercises[`${unitId}/${item.id}/${id}`]?.done === true);
  const shown = ids.map((id, at) => done[at] || taskMark(marks, unitId, item, id) !== undefined);
  const form = item.kind === "testout" ? items.find((entry) => entry.id === item.id) : undefined;
  return { done, shown, passed: form !== undefined && quickCheckPassed(unitId, form, items, progress) };
}

export type UnitProgress = {
  /** Core (not optional) items done, or all of them after a Quick Check pass. */
  done: number;
  total: number;
  /** 0 to 100. */
  percent: number;
  testedOut: boolean;
  /** Any item touched. */
  started: boolean;
  complete: boolean;
  /** Of `done`, the core items done only because a teacher marked them (0 without marks). */
  marked: number;
};

function isFinished(status: ItemStatus): boolean {
  return status === "done" || status === "tested-out";
}

/**
 * A unit's core items done, of how many. With `marks`, items the teacher marked count as done too (and `marked` says
 * how many of them the student hadn't done). Testing out stays the student's own: a mark is never a Quick Check pass.
 */
export function unitProgress(
  unit: Pick<ProgressUnit, "id" | "items">,
  progress: CourseProgress,
  marks: CourseMarks = NO_MARKS,
): UnitProgress {
  // A readiness unit: its required form is a core item, and nothing tests the unit out.
  if (readinessPlan(unit.items)) {
    const core = unit.items.filter((item) => !item.optional);
    const statusOf = (item: ProgressItem, from = marks) => itemStatus(unit.id, item, progress, unit.items, from);
    const statuses = unit.items.map((item) => ({ item, status: statusOf(item) }));
    const doneCore = statuses.filter(({ item, status }) => !item.optional && status === "done");
    const done = doneCore.length;
    const marked = marks === NO_MARKS ? 0 : doneCore.filter(({ item }) => !isFinished(statusOf(item, NO_MARKS))).length;
    return {
      done,
      total: core.length,
      percent: core.length === 0 ? 0 : Math.round((done / core.length) * 100),
      testedOut: false,
      started: statuses.some(({ status }) => status !== "not-started"),
      complete: core.length > 0 && done === core.length,
      marked,
    };
  }
  const core = unit.items.filter((item) => !item.optional && item.kind !== "testout");
  const testedOut = progress.testedOut[unit.id] === true;
  const statusOf = (item: ProgressItem, from = marks) => itemStatus(unit.id, item, progress, undefined, from);
  const statuses = unit.items.map((item) => ({ item, status: statusOf(item) }));
  const doneCore = statuses.filter(
    ({ item, status }) => !item.optional && item.kind !== "testout" && isFinished(status),
  );
  const done = testedOut ? core.length : doneCore.length;
  const total = core.length;
  const marked =
    marks === NO_MARKS || testedOut ? 0 : doneCore.filter(({ item }) => !isFinished(statusOf(item, NO_MARKS))).length;
  return {
    done,
    total,
    percent: total === 0 ? (testedOut ? 100 : 0) : Math.round((done / total) * 100),
    testedOut,
    started: testedOut || statuses.some(({ status }) => status !== "not-started"),
    complete: testedOut || (total > 0 && done === total),
    marked,
  };
}

/**
 * A readiness unit's core, done by the student, with no date saved yet: the unit page saves the date then (the spaced
 * re-check opens about a week later). It takes no teacher marks on purpose: a mark never writes into the student's
 * own progress, so the teacher's Undo can always take it away.
 */
export function readinessCoreDateDue(unit: Pick<ProgressUnit, "id" | "items">, progress: CourseProgress): boolean {
  return (
    readinessPlan(unit.items) !== null &&
    progress.readiness?.[unit.id]?.coreDoneAt === undefined &&
    unitProgress(unit, progress).complete
  );
}

/**
 * The first core item not done yet: the "Next up" marker. Undefined when the unit is complete. A readiness unit (all
 * its items passed in) follows its own order: the intro, the questions, the tasks, Mar'tu's notes after a miss, the
 * mini-boss, the explain question (readiness.ts). With `marks`, items the teacher marked are passed over.
 */
export function nextUpItem<T extends ProgressItem>(
  unitId: string,
  items: readonly T[],
  progress: CourseProgress,
  marks: CourseMarks = NO_MARKS,
): T | undefined {
  const plan = readinessPlan(items);
  if (plan) {
    const statusOf = (item: T) => itemStatus(unitId, item, progress, items, marks);
    return readinessNextUp(unitId, items, plan, progress, statusOf, markedById(marks, unitId, items));
  }
  if (progress.testedOut[unitId]) return undefined;
  return items.find(
    (item) =>
      !item.optional && item.kind !== "testout" && itemStatus(unitId, item, progress, undefined, marks) !== "done",
  );
}
