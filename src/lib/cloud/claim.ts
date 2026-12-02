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
import { courseHasWork } from "../course/progress-summary";
import { STUDENT_SEED_KEY } from "../course/student-seed";
import { outlineLessons, saveHasWork, type CampaignModuleOutline } from "../lesson/position";
import { PASSED_PREFIX, PROMPTS_PREFIX, SAVE_PREFIX, parseSave, saveKey, type PlaySave } from "../lesson/save-format";
import { mergeIntoBrowser, workFromKeys, type MergeResult } from "./transfer";

/** Which account this browser's saved work belongs to. */
export const OWNER_KEY = "emberkeep-cloud-owner";
/** Work set aside on this computer for the student it belongs to. Not a student key, so clearing keeps it. */
export const SET_ASIDE_KEY = "emberkeep-set-aside";
/** The most bundles one browser keeps. The oldest goes when there are more. */
export const MAX_SET_ASIDE = 8;

/** Everything in this browser that belongs to one student. */
export const STUDENT_KEYS: readonly string[] = [PROGRESS_KEY, STUDENT_SEED_KEY, "emberkeep-student"];
export const STUDENT_PREFIXES: readonly string[] = [SAVE_PREFIX, PROMPTS_PREFIX, PASSED_PREFIX];

export function isStudentKey(key: string): boolean {
  return STUDENT_KEYS.includes(key) || STUDENT_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/** Removes one student's saved work from this browser. */
export function clearStudentStorage(store: Pick<Storage, "length" | "key" | "removeItem">): void {
  const doomed: string[] = [];
  for (let index = 0; index < store.length; index += 1) {
    const key = store.key(index);
    if (key && isStudentKey(key)) doomed.push(key);
  }
  for (const key of doomed) store.removeItem(key);
}

/** The account this browser's saved work belongs to, or null (nobody yet, or storage blocked). */
export function readOwner(store: Pick<Storage, "getItem">): string | null {
  try {
    return store.getItem(OWNER_KEY) || null;
  } catch {
    return null;
  }
}

/** False when it couldn't be saved (storage blocked, or the page is reloading after a clear). */
export function setOwner(store: Pick<Storage, "setItem">, uid: string): boolean {
  if (browserStorageFrozen()) return false;
  try {
    store.setItem(OWNER_KEY, uid);
    return true;
  } catch {
    return false;
  }
}

export function clearOwner(store: Pick<Storage, "removeItem">): boolean {
  try {
    store.removeItem(OWNER_KEY);
    return true;
  } catch {
    return false;
  }
}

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
 * False when the bundle couldn't be saved (storage full or blocked, or the page is reloading): then nothing moved.
 */
export function setAside(
  store: Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">,
  options: { ownerUid?: string; declinedBy?: string[]; now?: Date } = {},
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
    const bundles = [...readBundles(store), bundle].slice(-MAX_SET_ASIDE);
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
 * Adds a bundle's work to this browser (the same merge as a progress file), then removes the bundle. Returns what
 * changed, or null when the bundle is gone or the work couldn't be written (then the bundle stays).
 */
export function takeBundle(
  store: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  id: string,
  outline: readonly CampaignModuleOutline[],
): MergeResult | null {
  const bundle = readBundles(store).find((item) => item.id === id);
  if (!bundle) return null;
  const result = mergeIntoBrowser(store, workFromKeys(bundle.keys), outline);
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
