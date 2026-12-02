/**
 * The signed-in student, shared by every page, and the sync of their progress to the class.
 *
 * - On sign-in, this browser's progress and the class copy are merged (merge.ts), shown, and saved both ways.
 * - After that, Intro to Python and campaign changes go through one save queue (save-queue.ts): at most one write
 *   every 40 seconds, and at once when the tab is hidden or closed, or the student signs out.
 * - A browser keeps one student's progress. When a different student signs in on it, the last student's
 *   progress is cleared from this browser first, so nobody's work ends up in someone else's account.
 */
import { useSyncExternalStore } from "react";
import type { CourseProgress } from "../course/contracts";
import { getCourseProgress, replaceCourseProgress, subscribeCourseProgress, parseProgress } from "../course/progress";
import {
  courseFields,
  joinClassroom,
  readOwnProgress,
  saveOwnProgress,
  signInMessage,
  signInWithSchoolGoogle,
  signOutOfClass,
  watchSignIn,
  type CampaignRow,
  type Identity,
  type ProgressDoc,
} from "./client";
import { cloudEnabled } from "./config";
import { isEmptyCourseProgress, mergeCourseProgress } from "./merge";
import {
  createSaveQueue,
  keepCompleted,
  sameRow,
  type CampaignRowInput,
  type SavePatch,
  type SaveQueue,
} from "./save-queue";

export type Placement = { classroomId: string; classroomName: string; joinCode: string };

export type CloudState = {
  status: "off" | "loading" | "signed-out" | "signed-in";
  identity: Identity | null;
  placement: Placement;
  /**
   * The student's class document: as it was at sign-in, plus every save since. Campaign rows are added as soon as
   * they are queued, so a Player that opens later sees the latest place.
   */
  saved: ProgressDoc | null;
  sync: "idle" | "pending" | "saving" | "saved" | "failed";
  /** When the last save reached the class (milliseconds since 1970). */
  savedAt?: number;
  /** Something the student should read, e.g. the account can't save to a class. */
  notice: string;
};

const NO_PLACEMENT: Placement = { classroomId: "", classroomName: "", joinCode: "" };
/** How long Sign out waits for the last save before it asks the student what to do. */
export const SIGN_OUT_WAIT_MS = 8000;
/** Which account this browser's saved progress belongs to. */
export const OWNER_KEY = "emberkeep-cloud-owner";
/** Everything in this browser that belongs to one student (cleared when another student signs in here). */
const STUDENT_KEYS = ["intro-python:v1", "intro-python:seed", "emberkeep-student"];
const STUDENT_PREFIXES = ["emberkeep-autosave:", "emberkeep-prompts:", "emberkeep-passed:"];
/** Shown when the class's rules turn saves away (for example, new rules aren't deployed yet). */
const SAVES_REFUSED =
  "Your class isn't taking saves right now. Your work is safe on this computer. Tell your teacher.";
const UNSAVED_AT_SIGN_OUT =
  "Your latest work isn't saved to your class yet. Check the internet, then try again. " +
  "If you sign out anyway, your work stays on this computer.";

let state: CloudState = {
  status: cloudEnabled ? "loading" : "off",
  identity: null,
  placement: NO_PLACEMENT,
  saved: null,
  sync: "idle",
  notice: "",
};
const listeners = new Set<() => void>();
let started = false;
/** The signed-in student's save queue, from the start of their sync until they sign out. */
let queue: SaveQueue | null = null;
let stopSync: (() => void) | null = null;
/** The course text the class has, so an unchanged course isn't sent again. */
let lastCourseText = "";
/** A join on its way. Saves wait for it, so they carry the new class and can't put the old one back. */
let joining: Promise<unknown> = Promise.resolve();

function set(patch: Partial<CloudState>) {
  state = { ...state, ...patch };
  for (const listener of [...listeners]) listener();
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Removes one student's saved play from this browser. Exported for tests. */
export function clearStudentStorage(store: Pick<Storage, "length" | "key" | "removeItem">): void {
  const doomed: string[] = [];
  for (let index = 0; index < store.length; index += 1) {
    const key = store.key(index);
    if (!key) continue;
    if (STUDENT_KEYS.includes(key) || STUDENT_PREFIXES.some((prefix) => key.startsWith(prefix))) doomed.push(key);
  }
  for (const key of doomed) store.removeItem(key);
}

/**
 * True when this browser holds another account's progress: it is cleared and the page reloads, so every screen
 * starts from the signed-in student's own class copy.
 */
function switchOwner(uid: string): boolean {
  const store = storage();
  if (!store) return false;
  let owner: string | null = null;
  try {
    owner = store.getItem(OWNER_KEY);
  } catch {
    return false;
  }
  if (owner === uid) return false;
  try {
    if (owner) clearStudentStorage(store);
    store.setItem(OWNER_KEY, uid);
  } catch {
    return false;
  }
  if (!owner) return false;
  window.location.reload();
  return true;
}

function courseText(progress: CourseProgress): string {
  return JSON.stringify(progress);
}

function errorCode(error: unknown): string {
  return typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
}

/** The student's document as this browser knows it, for adding a save to. */
function knownDoc(identity: Identity): ProgressDoc {
  return (
    state.saved ?? { uid: identity.uid, displayName: identity.displayName, email: identity.email, ...state.placement }
  );
}

/**
 * Sends one write from the queue: the course (only if the class copy is behind) and every waiting campaign row.
 * Resolves false when there was nothing to send.
 */
async function writePatch(identity: Identity, patch: SavePatch, live: () => boolean): Promise<boolean> {
  await joining;
  if (!live()) throw new Error("This save belongs to a student who signed out.");
  let course: ReturnType<typeof courseFields> | null = null;
  let sentCourse = "";
  if (patch.course) {
    const progress = getCourseProgress();
    const text = courseText(progress);
    if (text !== lastCourseText) {
      course = courseFields(progress);
      sentCourse = text;
    }
  }
  const updatedAt = new Date().toISOString();
  const rows = Object.entries(patch.campaign ?? {});
  if (!course && rows.length === 0) return false;
  const body: Partial<ProgressDoc> = { ...(course ?? {}) };
  if (rows.length > 0) {
    body.campaign = Object.fromEntries(rows.map(([moduleId, row]) => [moduleId, { ...row, updatedAt }]));
  }
  await saveOwnProgress(identity, state.placement, body);
  if (!live()) return true;
  if (course) lastCourseText = sentCourse;
  const doc = knownDoc(identity);
  const campaign = { ...doc.campaign };
  // A newer row queued during the write is already in `saved` and stays. Rows that are still current get the time.
  for (const [moduleId, row] of rows) {
    const current = campaign[moduleId];
    if (!current || sameRow(current, row)) campaign[moduleId] = { ...row, updatedAt };
  }
  set({ saved: { ...doc, ...(course ?? {}), ...state.placement, campaign } });
  return true;
}

function startSync(identity: Identity, saved: ProgressDoc | null) {
  stopSync?.();
  const local = getCourseProgress();
  const remote = saved?.course ? parseProgress(saved.course) : null;
  const merged = remote ? mergeCourseProgress(local, remote) : local;
  if (courseText(merged) !== courseText(local)) replaceCourseProgress(merged);
  lastCourseText = remote ? courseText(remote) : "";

  let live = true;
  const saves = createSaveQueue({
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    write: (patch) => writePatch(identity, patch, () => live),
    onStatus: (sync, info) => {
      if (!live) return;
      const patch: Partial<CloudState> = { sync };
      if (sync === "saved") {
        patch.savedAt = info.savedAt;
        if (state.notice === SAVES_REFUSED) patch.notice = "";
      }
      if (sync === "failed" && errorCode(info.error) === "permission-denied") patch.notice = SAVES_REFUSED;
      set(patch);
    },
  });
  queue = saves;

  // The merged course goes to the class at once when the class copy is behind (a write of its own, like a join).
  if (courseText(merged) !== lastCourseText && !(remote === null && isEmptyCourseProgress(merged))) {
    saves.queueCourse();
    void saves.flushNow();
  }

  const unsubscribe = subscribeCourseProgress(() => saves.queueCourse());
  // Waits one microtask, so a Player's own save on the same event gets into this write.
  const flushSoon = () => queueMicrotask(() => void saves.flushNow());
  const onVisibility = () => {
    if (document.visibilityState === "hidden") flushSoon();
  };
  const onOnline = () => {
    if (saves.pending()) void saves.flushNow();
  };
  window.addEventListener("pagehide", flushSoon);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("online", onOnline);
  stopSync = () => {
    live = false;
    saves.stop();
    unsubscribe();
    window.removeEventListener("pagehide", flushSoon);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("online", onOnline);
    if (queue === saves) queue = null;
    stopSync = null;
  };
}

async function onIdentity(identity: Identity | null) {
  if (!identity) {
    stopSync?.();
    set({
      status: "signed-out",
      identity: null,
      placement: NO_PLACEMENT,
      saved: null,
      sync: "idle",
      savedAt: undefined,
      notice: "",
    });
    return;
  }
  if (!identity.student) {
    stopSync?.();
    set({
      status: "signed-in",
      identity,
      placement: NO_PLACEMENT,
      saved: null,
      sync: "idle",
      savedAt: undefined,
      notice: identity.teacher
        ? ""
        : "This account can't save to a class. Sign out, then sign in with your school Google account.",
    });
    return;
  }
  // Saves still waiting for someone else can't go out under this account (the rules would refuse them).
  if (state.identity?.uid !== identity.uid) stopSync?.();
  if (switchOwner(identity.uid)) return;
  let saved: ProgressDoc | null = null;
  try {
    saved = await readOwnProgress(identity.uid);
  } catch {
    set({
      status: "signed-in",
      identity,
      placement: NO_PLACEMENT,
      saved: null,
      sync: "failed",
      savedAt: undefined,
      notice: "Your class progress couldn't load. Your work still saves on this computer.",
    });
    return;
  }
  const placement: Placement = saved
    ? { classroomId: saved.classroomId ?? "", classroomName: saved.classroomName ?? "", joinCode: saved.joinCode ?? "" }
    : NO_PLACEMENT;
  set({ status: "signed-in", identity, placement, saved, sync: "idle", savedAt: undefined, notice: "" });
  startSync(identity, saved);
}

/** Starts watching sign-in (once per page). Safe to call from every component that needs the session. */
export function startCloud(): void {
  if (started || !cloudEnabled || typeof window === "undefined") return;
  started = true;
  watchSignIn((identity) => void onIdentity(identity)).catch(() => {
    set({ status: "signed-out", notice: "Class sign-in couldn't start. Your work still saves on this computer." });
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  startCloud();
  return () => {
    listeners.delete(listener);
  };
}

const SERVER_STATE: CloudState = { ...state, status: cloudEnabled ? "loading" : "off" };

export function useCloud(): CloudState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => SERVER_STATE,
  );
}

export function cloudState(): CloudState {
  return state;
}

export async function signInGoogle(): Promise<string> {
  try {
    await signInWithSchoolGoogle();
    return "";
  } catch (error) {
    return signInMessage(error);
  }
}

/**
 * Sends the last saves, then signs out. When the saves can't get through (no internet, or the class refuses them),
 * it doesn't sign out: `unsaved` is true and the student can choose to sign out anyway.
 */
export async function signOut(anyway = false): Promise<{ message: string; unsaved: boolean }> {
  const saves = queue;
  if (!anyway && saves) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const gaveUp = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), SIGN_OUT_WAIT_MS);
    });
    const done = await Promise.race([saves.flushNow(), gaveUp]);
    clearTimeout(timer);
    if (!done) return { message: UNSAVED_AT_SIGN_OUT, unsaved: true };
  }
  try {
    await signOutOfClass();
    return { message: "", unsaved: false };
  } catch {
    return { message: "Sign-out didn't work. Try again.", unsaved: false };
  }
}

/** Sends every save that is waiting, at once. The Player calls this when the tab is hidden or closed. */
export function flushCloudSaves(): Promise<boolean> {
  return queue ? queue.flushNow() : Promise.resolve(true);
}

/** Puts the signed-in student in a class by its join code. Returns an error message, or "" when it worked. */
export async function joinWithCode(code: string): Promise<string> {
  const { identity, placement } = state;
  if (!identity?.student) return "Sign in with your school account first.";
  const saves = queue;
  // The join write carries the course when the class copy is behind, so that doesn't cost a second write.
  // Without a running sync (the class copy didn't load), the course isn't sent: it could be older than the class's.
  const progress = getCourseProgress();
  const text = courseText(progress);
  const course = saves && text !== lastCourseText ? courseFields(progress) : null;
  const attempt = (async () => {
    const result = await joinClassroom(identity, code, placement, course ?? {});
    if (state.identity?.uid !== identity.uid) return;
    if (result.wrote) {
      if (course) lastCourseText = text;
      saves?.noteOneOffWrite();
      set({ saved: { ...knownDoc(identity), ...(course ?? {}), ...result.placement } });
    }
    set({ placement: result.placement });
  })();
  joining = attempt.catch(() => undefined);
  try {
    await attempt;
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : "Could not join that class.";
  }
}

/** The campaign progress the class has for one module (from sign-in, plus saves queued since). */
export function savedCampaign(moduleId: string): CampaignRow | null {
  return state.saved?.campaign?.[moduleId] ?? null;
}

/**
 * Queues the campaign position for the class. It goes out with the next save (40 seconds at most), so the Player
 * never waits on the internet. Does nothing for accounts that don't save to a class.
 */
export function queueCampaign(moduleId: string, row: CampaignRowInput): void {
  const { identity, status } = state;
  const saves = queue;
  if (status !== "signed-in" || !identity?.student || !saves) return;
  const known = savedCampaign(moduleId);
  const next = keepCompleted(row, known);
  if (known && sameRow(known, next)) return;
  const doc = knownDoc(identity);
  // Saved here at once, so a Player that opens now sees this place, before the write goes out.
  const updatedAt = new Date().toISOString();
  set({ saved: { ...doc, campaign: { ...doc.campaign, [moduleId]: { ...next, updatedAt } } } });
  saves.queueCampaign(moduleId, next);
}
