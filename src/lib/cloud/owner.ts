/**
 * Whose saved work this browser holds, and clearing it. The class sign-in runs on every page and needs only this, so
 * it is kept apart from claim.ts, which reads saves (with zod) to find out what they hold.
 */
import { browserStorageFrozen } from "../browser-freeze";
import { PROGRESS_KEY } from "../course/progress";
import { STUDENT_SEED_KEY } from "../course/student-seed";
import { PASSED_PREFIX, PROMPTS_PREFIX, SAVE_PREFIX } from "../lesson/save-keys";

/** Which account this browser's saved work belongs to. */
export const OWNER_KEY = "emberkeep-cloud-owner";
/**
 * Set for a moment when a tab clears or moves this browser's saves and reloads. The site's other tabs hear it and
 * reload too: what they hold is from before, and must not be saved back. Not a student key, so clearing keeps it.
 */
export const RELOAD_TABS_KEY = "emberkeep-reload-tabs";

/** Work set aside on this computer for the student it belongs to (claim.ts). Not a student key: clearing keeps it. */
export const SET_ASIDE_KEY = "emberkeep-set-aside";
/**
 * Set when a student signs out with work the class doesn't have yet ("Sign out anyway"). It lists the versions of
 * the class copy that this browser's work was built on (their `courseUpdatedAt`). While the class still has one of
 * them, nobody saved newer work to it, so this browser's work is the newest. A student key: it is cleared, and set
 * aside, along with the work.
 */
export const UNSENT_KEY = "emberkeep-unsent";

/** Everything in this browser that belongs to one student. */
export const STUDENT_KEYS: readonly string[] = [PROGRESS_KEY, STUDENT_SEED_KEY, "emberkeep-student", UNSENT_KEY];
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

/**
 * True when another tab gave this browser's saves to someone else (or cleared them) after this page read them.
 * `pageOwner` is the owner this page started with (or set itself). The page then holds the last student's work and
 * must reload without saving any of it. A page that started with no owner shares the work another tab claimed.
 */
export function pageOutOfDate(pageOwner: string | null, storedOwner: string | null): boolean {
  return pageOwner !== null && storedOwner !== pageOwner;
}

/** Tells the site's other tabs to reload (see RELOAD_TABS_KEY). Nothing is left behind in storage. */
export function tellOtherTabsToReload(store: Pick<Storage, "setItem" | "removeItem">, now = Date.now()): void {
  try {
    store.setItem(RELOAD_TABS_KEY, String(now));
    store.removeItem(RELOAD_TABS_KEY);
  } catch {
    // Storage blocked: there are no saves in it for the other tabs to write back.
  }
}

/** True for the storage event another tab's tellOtherTabsToReload sends (its removal right after is not). */
export function isReloadSignal(event: { key: string | null; newValue: string | null }): boolean {
  return event.key === RELOAD_TABS_KEY && event.newValue !== null;
}

/** What UNSENT_KEY holds: whose work it is, and the class copies it was built on. */
export type UnsentWork = { uid: string; classCopies: string[] };

/** The marker's text for a student, with each class copy once. */
export function unsentText(uid: string, classCopies: readonly string[]): string {
  return JSON.stringify({ uid, classCopies: [...new Set(classCopies)] } satisfies UnsentWork);
}

/** The marker read back, or null when it is missing or broken. */
export function parseUnsent(raw: string | null | undefined): UnsentWork | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { uid, classCopies } = parsed as Record<string, unknown>;
    if (typeof uid !== "string" || !uid || !Array.isArray(classCopies)) return null;
    return { uid, classCopies: classCopies.filter((copy): copy is string => typeof copy === "string") };
  } catch {
    return null;
  }
}
