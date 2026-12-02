/**
 * The progress file: a copy of this browser's saved work that a student can download and add back later, on this
 * computer or another one. The same merge also brings back work that was set aside on a shared computer.
 *
 * Adding work never takes any away. The course is merged (a task done anywhere stays done), a module's save is
 * replaced only when the added one is further along (or at the same place, when this browser's save holds no work),
 * and remembered prompts and passing code only fill gaps.
 */
import { browserStorageFrozen } from "../browser-freeze";
import type { CourseProgress } from "../course/contracts";
import { PROGRESS_KEY, emptyProgress, normalizeProgress, parseProgress } from "../course/progress";
import { isAhead, outlineLessons, positionFromSave, saveHasWork, type CampaignModuleOutline } from "../lesson/position";
import { PASSED_PREFIX, PROMPTS_PREFIX, SAVE_PREFIX, parseSave, saveKey, type PlaySave } from "../lesson/save-format";
import { mergeCourseProgress, sameCourseProgress } from "./merge";

export const PROGRESS_FILE_KIND = "emberkeep-progress";
/** Far bigger than any real progress file. Anything larger is not one. */
export const MAX_PROGRESS_FILE_BYTES = 2 * 1024 * 1024;
export const NOT_A_PROGRESS_FILE = "That file isn't an Emberkeep progress file.";
const TOO_BIG = "That file is too big to be an Emberkeep progress file.";
const NEWER_FILE = "That progress file is from a newer version of Emberkeep. Reload the page, then try again.";

/** The browser storage the file is read from and added to. */
export type BrowserStore = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;

export type FileStudent = { name: string; email: string };

/** The saved work in a file (or in work set aside on a shared computer). */
export type SavedWork = {
  course: CourseProgress;
  /** moduleId → that module's save */
  campaign: Record<string, PlaySave>;
  /** "emberkeep-prompts:<moduleId>" and "emberkeep-passed:<moduleId>" → the raw saved text */
  extra: Record<string, string>;
};

export type ProgressFile = SavedWork & {
  kind: typeof PROGRESS_FILE_KIND;
  version: 1;
  exportedAt: string;
  /** Whose work it is, when they were signed in. Null for work saved on a computer with nobody signed in. */
  student: FileStudent | null;
};

export type ParsedProgressFile = { ok: true; file: ProgressFile } | { ok: false; error: string };

/** What adding work changed in this browser. */
export type MergeResult = {
  /** The course as this browser has it now. */
  course: CourseProgress;
  courseChanged: boolean;
  /** Modules whose save was replaced, because the added one was further along or this browser's held no work. */
  modules: string[];
  /** Remembered prompts and passing code that gained parts. */
  extras: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True for the keys of remembered prompts and passing code: they travel in the file's `extra`. */
export function isExtraKey(key: string): boolean {
  return [PROMPTS_PREFIX, PASSED_PREFIX].some(
    (prefix) => key.startsWith(prefix) && key.length > prefix.length && key.length <= prefix.length + 200,
  );
}

/** The saved work in a set of raw browser keys (the course, module saves, prompts and passing code). */
export function workFromKeys(keys: Readonly<Record<string, string>>): SavedWork {
  const campaign: Record<string, PlaySave> = {};
  const extra: Record<string, string> = {};
  for (const [key, raw] of Object.entries(keys)) {
    if (key.startsWith(SAVE_PREFIX)) {
      const moduleId = key.slice(SAVE_PREFIX.length);
      const save = parseSave(raw, moduleId);
      if (save) campaign[moduleId] = save;
    } else if (isExtraKey(key)) {
      extra[key] = raw;
    }
  }
  return { course: parseProgress(keys[PROGRESS_KEY]), campaign, extra };
}

function readKeys(store: Pick<Storage, "length" | "key" | "getItem">): Record<string, string> {
  const keys: Record<string, string> = {};
  try {
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (!key || !(key === PROGRESS_KEY || key.startsWith(SAVE_PREFIX) || isExtraKey(key))) continue;
      const value = store.getItem(key);
      if (value !== null) keys[key] = value;
    }
  } catch {
    // Storage blocked: there is nothing saved to copy.
  }
  return keys;
}

/** This browser's saved work as the text of a progress file. */
export function exportProgress(
  store: Pick<Storage, "length" | "key" | "getItem">,
  student: FileStudent | null,
  now: Date = new Date(),
): string {
  const file: ProgressFile = {
    kind: PROGRESS_FILE_KIND,
    version: 1,
    exportedAt: now.toISOString(),
    student,
    ...workFromKeys(readKeys(store)),
  };
  return JSON.stringify(file, null, 2);
}

/**
 * "emberkeep-progress-ava-r-2026-12-02.json": the student's name (or "this-computer" when nobody is signed in) and
 * the day, in this computer's own calendar.
 */
export function progressFileName(name: string | null | undefined, now: Date = new Date()): string {
  const slug = (name ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  return `emberkeep-progress-${slug || "this-computer"}-${day}.json`;
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Reads a progress file. Anything that isn't valid inside it (a broken save, an unknown key) is left out, so a
 * damaged file still brings back what it can. The error is a sentence to show the student.
 */
export function parseProgressFile(text: string): ParsedProgressFile {
  if (text.length > MAX_PROGRESS_FILE_BYTES || byteLength(text) > MAX_PROGRESS_FILE_BYTES) {
    return { ok: false, error: TOO_BIG };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: NOT_A_PROGRESS_FILE };
  }
  if (!isRecord(raw) || raw.kind !== PROGRESS_FILE_KIND) return { ok: false, error: NOT_A_PROGRESS_FILE };
  if (raw.version !== 1) {
    return { ok: false, error: typeof raw.version === "number" && raw.version > 1 ? NEWER_FILE : NOT_A_PROGRESS_FILE };
  }
  const campaign: Record<string, PlaySave> = {};
  if (isRecord(raw.campaign)) {
    for (const [moduleId, value] of Object.entries(raw.campaign)) {
      const save = parseSave(JSON.stringify(value), moduleId);
      if (save) campaign[moduleId] = save;
    }
  }
  const extra: Record<string, string> = {};
  if (isRecord(raw.extra)) {
    for (const [key, value] of Object.entries(raw.extra)) {
      if (isExtraKey(key) && typeof value === "string") extra[key] = value;
    }
  }
  let student: FileStudent | null = null;
  if (isRecord(raw.student) && typeof raw.student.name === "string" && typeof raw.student.email === "string") {
    student = { name: raw.student.name.trim(), email: raw.student.email.trim().toLowerCase() };
  }
  return {
    ok: true,
    file: {
      kind: PROGRESS_FILE_KIND,
      version: 1,
      exportedAt: typeof raw.exportedAt === "string" ? raw.exportedAt : "",
      student,
      course: raw.course === undefined ? emptyProgress() : normalizeProgress(raw.course),
      campaign,
      extra,
    },
  };
}

/** A saved part → text map (prompts, passing code), or null when the text isn't one. */
function textRecord(raw: string | null): Record<string, string> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) if (typeof value === "string") out[key] = value;
    return out;
  } catch {
    return null;
  }
}

/** The writes that add `work` to this browser, and what they change. Throws when storage can't be read. */
function planMerge(
  store: Pick<Storage, "getItem">,
  work: SavedWork,
  outline: readonly CampaignModuleOutline[],
): { writes: [string, string][]; result: MergeResult } {
  const writes: [string, string][] = [];
  const local = parseProgress(store.getItem(PROGRESS_KEY));
  const course = mergeCourseProgress(local, work.course);
  const courseChanged = !sameCourseProgress(course, local);
  if (courseChanged) writes.push([PROGRESS_KEY, JSON.stringify(course)]);

  const modules: string[] = [];
  for (const module of outline) {
    const added = work.campaign[module.id];
    if (!added) continue;
    const lessons = outlineLessons(module);
    const addedAt = positionFromSave(added, lessons);
    if (!addedAt || !saveHasWork(added, lessons)) continue;
    const own = parseSave(store.getItem(saveKey(module.id)), module.id);
    const ownAt = own ? positionFromSave(own, lessons) : null;
    if (own && ownAt && !isAhead(addedAt, ownAt, lessons)) {
      // At the same place, a save from only opening the module gives way to one with passed parts or typed code.
      const samePlace = !isAhead(ownAt, addedAt, lessons);
      if (!samePlace || saveHasWork(own, lessons)) continue;
    }
    writes.push([saveKey(module.id), JSON.stringify(added)]);
    modules.push(module.id);
  }

  const extras: string[] = [];
  for (const [key, raw] of Object.entries(work.extra)) {
    if (!isExtraKey(key)) continue;
    const added = textRecord(raw);
    if (!added) continue;
    const own = textRecord(store.getItem(key)) ?? {};
    const missing = Object.entries(added).filter(([part]) => !Object.prototype.hasOwnProperty.call(own, part));
    if (missing.length === 0) continue;
    writes.push([key, JSON.stringify({ ...own, ...Object.fromEntries(missing) })]);
    extras.push(key);
  }
  return { writes, result: { course, courseChanged, modules, extras } };
}

/**
 * Adds saved work to this browser's own (see the top of this file for how). Only modules in the outline are added:
 * a save for anything else couldn't be opened. Returns what changed, or null when nothing could be written (storage
 * full or blocked, or the page is reloading); then the browser is left as it was.
 */
export function mergeIntoBrowser(
  store: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  work: SavedWork,
  outline: readonly CampaignModuleOutline[],
): MergeResult | null {
  if (browserStorageFrozen()) return null;
  let plan: ReturnType<typeof planMerge>;
  try {
    plan = planMerge(store, work, outline);
  } catch {
    return null; // storage blocked
  }
  const { writes, result } = plan;

  // All or nothing: when one write doesn't fit, the ones before it are put back.
  const before: [string, string | null][] = [];
  try {
    for (const [key, value] of writes) {
      before.push([key, store.getItem(key)]);
      store.setItem(key, value);
    }
  } catch {
    for (const [key, value] of before.reverse()) {
      try {
        if (value === null) store.removeItem(key);
        else store.setItem(key, value);
      } catch {
        // Putting the old text back can't fail for lack of room: it fit before.
      }
    }
    return null;
  }
  return result;
}
