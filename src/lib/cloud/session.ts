/**
 * The signed-in student, shared by every page, and the sync of their Intro to Python progress to the class.
 *
 * - On sign-in, this browser's progress and the class copy are merged (merge.ts), shown, and saved both ways.
 * - After that, every change is saved to the class a few seconds later, and again when the tab is hidden.
 * - A browser keeps one student's progress. When a different student signs in on it, the last student's
 *   progress is cleared from this browser first, so nobody's work ends up in someone else's account.
 */
import { useSyncExternalStore } from "react";
import type { CourseProgress } from "../course/contracts";
import { getCourseProgress, replaceCourseProgress, subscribeCourseProgress, parseProgress } from "../course/progress";
import {
  joinClassroom,
  readOwnProgress,
  saveCampaignProgress,
  saveCourseProgress,
  signInMessage,
  signInWithSchoolGoogle,
  signInWithUsername,
  signOutOfClass,
  watchSignIn,
  type CampaignRow,
  type Identity,
  type ProgressDoc,
} from "./client";
import { cloudEnabled } from "./config";
import { isEmptyCourseProgress, mergeCourseProgress } from "./merge";

export type Placement = { classroomId: string; classroomName: string; joinCode: string };

export type CloudState = {
  status: "off" | "loading" | "signed-out" | "signed-in";
  identity: Identity | null;
  placement: Placement;
  /** The student's class document as it was at sign-in (campaign progress is read from it). */
  saved: ProgressDoc | null;
  sync: "idle" | "saving" | "saved" | "failed";
  /** Something the student should read, e.g. the account can't save to a class. */
  notice: string;
};

const NO_PLACEMENT: Placement = { classroomId: "", classroomName: "", joinCode: "" };
/**
 * At most one save to the class this often while a student works (code autosaves on every keystroke). Hiding or
 * closing the tab saves at once. Keeps a class of 30 well inside Firebase's free daily limits.
 */
export const COURSE_SYNC_DELAY_MS = 20000;
/** Which account this browser's saved progress belongs to. */
export const OWNER_KEY = "emberkeep-cloud-owner";
/** Everything in this browser that belongs to one student (cleared when another student signs in here). */
const STUDENT_KEYS = ["intro-python:v1", "intro-python:seed", "emberkeep-student"];
const STUDENT_PREFIXES = ["emberkeep-autosave:", "emberkeep-prompts:", "emberkeep-passed:"];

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
let stopCourse: (() => void) | null = null;
let courseTimer: ReturnType<typeof setTimeout> | null = null;
let lastCourseText = "";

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

async function pushCourse(): Promise<void> {
  courseTimer = null;
  const { identity, placement } = state;
  if (!identity?.student) return;
  const progress = getCourseProgress();
  const text = courseText(progress);
  if (text === lastCourseText) return;
  set({ sync: "saving" });
  try {
    await saveCourseProgress(identity, placement, progress);
    lastCourseText = text;
    set({ sync: "saved" });
  } catch {
    set({ sync: "failed" });
  }
}

function scheduleCourse(delay = COURSE_SYNC_DELAY_MS) {
  if (courseTimer !== null) {
    if (delay > 0) return; // a save is already on its way and will carry this change
    clearTimeout(courseTimer);
  }
  courseTimer = setTimeout(() => void pushCourse(), delay);
}

function flushCourse() {
  if (courseTimer === null) return;
  clearTimeout(courseTimer);
  void pushCourse();
}

function startCourseSync(saved: ProgressDoc | null) {
  stopCourse?.();
  const local = getCourseProgress();
  const remote = saved?.course ? parseProgress(saved.course) : null;
  const merged = remote ? mergeCourseProgress(local, remote) : local;
  if (courseText(merged) !== courseText(local)) replaceCourseProgress(merged);
  lastCourseText = remote ? courseText(remote) : "";
  if (courseText(merged) !== lastCourseText && !(remote === null && isEmptyCourseProgress(merged))) {
    scheduleCourse(0);
  }
  const unsubscribe = subscribeCourseProgress(() => scheduleCourse());
  const onHide = () => {
    if (document.visibilityState === "hidden") flushCourse();
  };
  window.addEventListener("pagehide", flushCourse);
  document.addEventListener("visibilitychange", onHide);
  stopCourse = () => {
    unsubscribe();
    window.removeEventListener("pagehide", flushCourse);
    document.removeEventListener("visibilitychange", onHide);
    if (courseTimer !== null) clearTimeout(courseTimer);
    courseTimer = null;
    stopCourse = null;
  };
}

async function onIdentity(identity: Identity | null) {
  if (!identity) {
    stopCourse?.();
    set({ status: "signed-out", identity: null, placement: NO_PLACEMENT, saved: null, sync: "idle", notice: "" });
    return;
  }
  if (!identity.student) {
    stopCourse?.();
    set({
      status: "signed-in",
      identity,
      placement: NO_PLACEMENT,
      saved: null,
      sync: "idle",
      notice: identity.teacher
        ? ""
        : "This account can't save to a class. Sign out, then sign in with your school Google account.",
    });
    return;
  }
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
      notice: "Your class progress couldn't load. Your work still saves on this computer.",
    });
    return;
  }
  const placement: Placement = saved
    ? { classroomId: saved.classroomId ?? "", classroomName: saved.classroomName ?? "", joinCode: saved.joinCode ?? "" }
    : NO_PLACEMENT;
  set({ status: "signed-in", identity, placement, saved, sync: "idle", notice: "" });
  startCourseSync(saved);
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

export async function signInUsername(username: string, password: string): Promise<string> {
  if (!username.trim() || !password) return "Type your username and password.";
  try {
    await signInWithUsername(username, password);
    return "";
  } catch (error) {
    return signInMessage(error);
  }
}

export async function signOut(): Promise<void> {
  flushCourse();
  await signOutOfClass();
}

/** Puts the signed-in student in a class by its join code. Returns an error message, or "" when it worked. */
export async function joinWithCode(code: string): Promise<string> {
  const { identity, placement } = state;
  if (!identity?.student) return "Sign in with your school account first.";
  try {
    const next = await joinClassroom(identity, code, placement);
    set({ placement: next });
    lastCourseText = "";
    scheduleCourse(0);
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : "Could not join that class.";
  }
}

/** The campaign progress saved to the class for one module, from sign-in. */
export function savedCampaign(moduleId: string): CampaignRow | null {
  return state.saved?.campaign?.[moduleId] ?? null;
}

/** Saves the campaign position to the class. Resolves false when it could not be saved. */
export async function saveCampaign(moduleId: string, row: Omit<CampaignRow, "updatedAt">): Promise<boolean> {
  const { identity, placement } = state;
  if (!identity?.student) return false;
  try {
    await saveCampaignProgress(identity, placement, moduleId, row);
    const updatedAt = new Date().toISOString();
    const saved = state.saved ?? {
      uid: identity.uid,
      displayName: identity.displayName,
      email: identity.email,
      ...placement,
    };
    set({ saved: { ...saved, campaign: { ...saved.campaign, [moduleId]: { ...row, updatedAt } } }, sync: "saved" });
    return true;
  } catch {
    set({ sync: "failed" });
    return false;
  }
}
