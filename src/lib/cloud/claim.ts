/**
 * Who this browser's saved work belongs to. A browser keeps one student's work, and the class sign-in has to know
 * whose it is before it sends any of it to a class:
 *
 * - The owner key names the account the saved work belongs to.
 * - Work nobody has claimed (saved before accounts, or by a student who said "No, it isn't mine") can be set aside
 *   in a bundle. It stays on this computer until the right student signs in and says it is theirs.
 *
 * The class's own sign-in copies (`firebase:*`) and the teacher's in-browser classroom
 * (`emberkeep-classroom-local`) are never touched here.
 */
import { browserStorageFrozen } from "../browser-freeze";
import type { CourseProgress } from "../course/contracts";
import { PROGRESS_KEY, parseProgress } from "../course/progress";
import { courseHasWork, courseWorkSummary, courseWorkText, type UnitName } from "../course/progress-summary";
import { STUDENT_SEED_KEY } from "../course/student-seed";
import {
  isAhead,
  outlineLessons,
  positionFromSave,
  saveHasWork,
  shouldReport,
  startOf,
  type CampaignModuleOutline,
  type CampaignPosition,
  type PlayPosition,
} from "../lesson/position";
import { parseSave, saveKey, type PlaySave } from "../lesson/save-format";
import { mergeCourseProgress } from "./merge";
import { SET_ASIDE_KEY, UNSENT_KEY, clearStudentStorage, isStudentKey, parseUnsent } from "./owner";
import { mergeIntoBrowser, workFromKeys, type MergeResult } from "./transfer";

// Who owns the work, and clearing it, are in owner.ts (the sign-in on every page needs them without zod).
export {
  OWNER_KEY,
  SET_ASIDE_KEY,
  STUDENT_KEYS,
  STUDENT_PREFIXES,
  UNSENT_KEY,
  clearOwner,
  clearStudentStorage,
  isStudentKey,
  readOwner,
  setOwner,
} from "./owner";

/** The most bundles one browser keeps. The oldest goes when there are more. */
export const MAX_SET_ASIDE = 8;

export type BrowserWork = {
  /** True when there is real work, not just pages and modules opened. */
  hasWork: boolean;
  course: CourseProgress;
  /** moduleId → save, for the modules in the outline (with or without work). */
  saves: Record<string, PlaySave>;
};

/** The saved work in this browser (or in a bundle, through bundleStore). */
export function readBrowserWork(
  store: Pick<Storage, "getItem">,
  outline: readonly CampaignModuleOutline[],
): BrowserWork {
  const read = (key: string) => {
    try {
      return store.getItem(key);
    } catch {
      return null;
    }
  };
  const course = parseProgress(read(PROGRESS_KEY));
  const saves: Record<string, PlaySave> = {};
  let campaignWork = false;
  for (const module of outline) {
    const save = parseSave(read(saveKey(module.id)), module.id);
    if (!save) continue;
    saves[module.id] = save;
    if (saveHasWork(save, outlineLessons(module))) campaignWork = true;
  }
  return { hasWork: courseHasWork(course) || campaignWork, course, saves };
}

/** Where one module's save puts the student, in words: "part 5 of 8", "lesson 2 of 3, part 1 of 6", "finished". */
function placeText(module: CampaignModuleOutline, save: PlaySave): string {
  const lessons = outlineLessons(module);
  const position = positionFromSave(save, lessons);
  if (!position) return "";
  const lessonIndex = lessons.findIndex((lesson) => lesson.id === position.lessonId);
  const lesson = lessons[lessonIndex];
  const lessonText = lessons.length > 1 ? `lesson ${lessonIndex + 1} of ${lessons.length}` : "";
  if (position.status === "completed") {
    return lessonIndex === lessons.length - 1 ? "finished" : `${lessonText} finished`;
  }
  const part = lesson.beats.findIndex((beat) => beat.id === position.beatId);
  const partText = `part ${part + 1} of ${lesson.beats.length}`;
  return lessonText ? `${lessonText}, ${partText}` : partText;
}

/**
 * The work in words, for asking a student whether it is theirs: "Intro to Python: Units 1–3, 14 tasks done;
 * Leylines Awaken: part 5 of 8; Friends In Low Places: finished". Modules only opened aren't listed.
 */
export function workText(
  work: BrowserWork,
  outline: readonly CampaignModuleOutline[],
  units: readonly UnitName[],
): string {
  const parts: string[] = [];
  const course = courseWorkText(courseWorkSummary(work.course, units));
  if (course) parts.push(course);
  for (const module of outline) {
    const save = work.saves[module.id];
    if (!save || !saveHasWork(save, outlineLessons(module))) continue;
    const place = placeText(module, save);
    if (place) parts.push(`${module.title}: ${place}`);
  }
  return parts.length > 0 ? parts.join("; ") : "some saved work";
}

/**
 * For each module, the place this browser's save puts the student, when that is further along than the class has
 * (`known`, by module). These go to the class when the student signs in, even for modules they don't open.
 */
export function campaignRowsAhead(
  store: Pick<Storage, "getItem">,
  outline: readonly CampaignModuleOutline[],
  known: Readonly<Record<string, PlayPosition>> | undefined,
): Record<string, CampaignPosition> {
  const rows: Record<string, CampaignPosition> = {};
  for (const module of outline) {
    let raw: string | null = null;
    try {
      raw = store.getItem(saveKey(module.id));
    } catch {
      return rows; // storage blocked: nothing saved here to send
    }
    const save = parseSave(raw, module.id);
    if (!save) continue;
    const lessons = outlineLessons(module);
    const position = positionFromSave(save, lessons);
    if (position && shouldReport(position, known?.[module.id] ?? null, lessons)) rows[module.id] = position;
  }
  return rows;
}

/** A class row as campaignRowsToSend compares it: the place, and the code and time it was saved with. */
type KnownRow = PlayPosition & { latestCode?: string; updatedAt?: string };

/** True when the save was made after the class row (a row with no readable time counts as older). */
function savedAfter(savedAt: string, updatedAt: string | undefined): boolean {
  const saved = Date.parse(savedAt);
  const known = Date.parse(updatedAt ?? "");
  if (Number.isNaN(saved)) return false;
  return Number.isNaN(known) || saved > known;
}

/**
 * What the class should be sent for each module, from this browser's saves: the place when it is further along than
 * the class has (as campaignRowsAhead), and also the place when it is level with the class but holds code typed
 * there that the class doesn't have. That code was saved here after the class's row, so its save didn't get through
 * (no internet, "Sign out anyway", or the tab closed first). Sign-in and sign-out send these, so code that only this
 * browser has is never cleared away. With no class row, code typed at the very first part counts too.
 */
export function campaignRowsToSend(
  store: Pick<Storage, "getItem">,
  outline: readonly CampaignModuleOutline[],
  known: Readonly<Record<string, KnownRow>> | undefined,
): Record<string, CampaignPosition> {
  const rows: Record<string, CampaignPosition> = {};
  for (const module of outline) {
    let raw: string | null = null;
    try {
      raw = store.getItem(saveKey(module.id));
    } catch {
      return rows; // storage blocked: nothing saved here to send
    }
    const save = parseSave(raw, module.id);
    if (!save) continue;
    const lessons = outlineLessons(module);
    const position = positionFromSave(save, lessons);
    if (!position) continue;
    const row = known?.[module.id] ?? null;
    if (shouldReport(position, row, lessons)) {
      rows[module.id] = position;
      continue;
    }
    const level = row ?? startOf(lessons);
    if (!level || isAhead(level, position, lessons)) continue;
    // No code typed at that part here: nothing to add, and the class may have code typed there somewhere else.
    if (position.latestCode === "" || position.latestCode === (row?.latestCode ?? "")) continue;
    if (!row || savedAfter(save.savedAt, row.updatedAt)) rows[module.id] = position;
  }
  return rows;
}

export type ClaimDecision = "same" | "switch" | "ask-local" | "adopt";

/**
 * What to do with this browser's saved work when a student signs in:
 * - "same": it is already theirs.
 * - "switch": it is another student's. Set it aside for them and start this student from their class copy.
 * - "ask-local": nobody has claimed it and it holds real work. Ask the student whether it is theirs.
 * - "adopt": nobody has claimed it and there is nothing in it worth asking about. It becomes theirs.
 */
export function decideClaim(input: { owner: string | null; uid: string; hasWork: boolean }): ClaimDecision {
  if (input.owner === input.uid) return "same";
  if (input.owner) return "switch";
  return input.hasWork ? "ask-local" : "adopt";
}

/** Work set aside on this computer. `keys` holds the raw saved text of the student keys, except the seed. */
export type SetAsideBundle = {
  id: string;
  savedAt: string;
  /** Whose it is, when that is known (it was set aside because another student signed in). */
  ownerUid?: string;
  /** Students who said it isn't theirs. They aren't asked again. */
  declinedBy: string[];
  keys: Record<string, string>;
};

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === "string")
  );
}

function cleanBundle(value: unknown): SetAsideBundle | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || !raw.id || typeof raw.savedAt !== "string" || !isStringRecord(raw.keys)) {
    return null;
  }
  const declinedBy = Array.isArray(raw.declinedBy)
    ? raw.declinedBy.filter((uid): uid is string => typeof uid === "string")
    : [];
  const bundle: SetAsideBundle = { id: raw.id, savedAt: raw.savedAt, declinedBy, keys: raw.keys };
  if (typeof raw.ownerUid === "string" && raw.ownerUid) bundle.ownerUid = raw.ownerUid;
  return bundle;
}

/** The bundles set aside on this computer, oldest first. Broken ones are left out. */
export function readBundles(store: Pick<Storage, "getItem">): SetAsideBundle[] {
  try {
    const parsed: unknown = JSON.parse(store.getItem(SET_ASIDE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.map(cleanBundle).filter((bundle): bundle is SetAsideBundle => bundle !== null);
  } catch {
    return [];
  }
}

function writeBundles(store: Pick<Storage, "setItem" | "removeItem">, bundles: readonly SetAsideBundle[]): boolean {
  if (browserStorageFrozen()) return false;
  try {
    if (bundles.length === 0) store.removeItem(SET_ASIDE_KEY);
    else store.setItem(SET_ASIDE_KEY, JSON.stringify(bundles));
    return true;
  } catch {
    return false;
  }
}

/** Reads a bundle as if it were a browser's storage (for readBrowserWork). */
export function bundleStore(bundle: SetAsideBundle): Pick<Storage, "getItem"> {
  return { getItem: (key) => (Object.prototype.hasOwnProperty.call(bundle.keys, key) ? bundle.keys[key] : null) };
}

/**
 * The bundle to offer a student who just signed in: their own (brought back without asking), or else the first one
 * nobody owns that they haven't already said no to (they are asked).
 */
export function bundleFor(
  uid: string,
  bundles: readonly SetAsideBundle[],
): { bundle: SetAsideBundle; owned: boolean } | null {
  const own = bundles.find((bundle) => bundle.ownerUid === uid);
  if (own) return { bundle: own, owned: true };
  const offered = bundles.find((bundle) => !bundle.ownerUid && !bundle.declinedBy.includes(uid));
  return offered ? { bundle: offered, owned: false } : null;
}

function bundleId(now: Date): string {
  return `${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Moves the student keys into a new bundle (the oldest bundle goes when there are too many), then clears them.
 * `keepFor` is the student signing in: their own bundle never goes to make room, because they get it back next.
 * False when the bundle couldn't be saved (storage full or blocked, or the page is reloading): then nothing moved.
 */
export function setAside(
  store: Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">,
  options: { ownerUid?: string; declinedBy?: string[]; keepFor?: string; now?: Date } = {},
): boolean {
  if (browserStorageFrozen()) return false;
  const keys: Record<string, string> = {};
  try {
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      // The seed only shuffles quiz choices. The next student gets their own.
      if (!key || !isStudentKey(key) || key === STUDENT_SEED_KEY) continue;
      const value = store.getItem(key);
      if (value !== null) keys[key] = value;
    }
  } catch {
    return false;
  }
  if (Object.keys(keys).length > 0) {
    const now = options.now ?? new Date();
    const bundle: SetAsideBundle = {
      id: bundleId(now),
      savedAt: now.toISOString(),
      declinedBy: [...new Set(options.declinedBy ?? [])],
      keys,
    };
    if (options.ownerUid) bundle.ownerUid = options.ownerUid;
    const bundles = [...readBundles(store), bundle];
    while (bundles.length > MAX_SET_ASIDE) {
      const oldest = bundles.findIndex((item) => !(options.keepFor && item.ownerUid === options.keepFor));
      bundles.splice(Math.max(0, oldest), 1);
    }
    if (!writeBundles(store, bundles)) return false;
  }
  try {
    clearStudentStorage(store);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when a bundle's Intro to Python work is newer than the class copy: its student signed out with saves that
 * hadn't got through ("Sign out anyway"), and the class copy is still one this work was built on (`classUpdatedAt`
 * is its `courseUpdatedAt`, "" when it has none). Then nobody saved anything newer to the class since.
 */
export function bundleIsNewer(bundle: SetAsideBundle, classUpdatedAt: string): boolean {
  const unsent = parseUnsent(bundle.keys[UNSENT_KEY]);
  return unsent !== null && unsent.uid === bundle.ownerUid && unsent.classCopies.includes(classUpdatedAt);
}

/**
 * Adds a bundle's work to this browser (the same merge as a progress file), then removes the bundle. Returns what
 * changed, or null when the bundle is gone or the work couldn't be written (then the bundle stays).
 *
 * `classCourse` is the student's class copy of Intro to Python (`classUpdatedAt`: its `courseUpdatedAt`). Usually it
 * is newer than work left on a computer (the student went on working somewhere else), so its code and choices win
 * over the bundle's, and the bundle only adds what the class copy is missing. Work set aside after "Sign out anyway"
 * is the exception while the class copy hasn't changed since (bundleIsNewer): then the bundle's code wins, since
 * it is the work that never got through. (This browser's own code still wins over both, as in every merge: it is
 * what is on the student's screen.)
 */
export function takeBundle(
  store: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  id: string,
  outline: readonly CampaignModuleOutline[],
  classCourse: CourseProgress | null = null,
  classUpdatedAt = "",
): MergeResult | null {
  const bundle = readBundles(store).find((item) => item.id === id);
  if (!bundle) return null;
  const work = workFromKeys(bundle.keys);
  if (classCourse) {
    work.course = bundleIsNewer(bundle, classUpdatedAt)
      ? mergeCourseProgress(work.course, classCourse)
      : mergeCourseProgress(classCourse, work.course);
  }
  const result = mergeIntoBrowser(store, work, outline);
  if (result) removeBundle(store, id);
  return result;
}

/** Remembers that this student said the bundle isn't theirs. */
export function declineBundle(
  store: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  id: string,
  uid: string,
): boolean {
  const bundles = readBundles(store);
  if (!bundles.some((bundle) => bundle.id === id)) return false;
  return writeBundles(
    store,
    bundles.map((bundle) =>
      bundle.id === id && !bundle.declinedBy.includes(uid)
        ? { ...bundle, declinedBy: [...bundle.declinedBy, uid] }
        : bundle,
    ),
  );
}

export function removeBundle(store: Pick<Storage, "getItem" | "setItem" | "removeItem">, id: string): boolean {
  const bundles = readBundles(store);
  if (!bundles.some((bundle) => bundle.id === id)) return true;
  return writeBundles(
    store,
    bundles.filter((bundle) => bundle.id !== id),
  );
}
