/**
 * The signed-in student, shared by every page, and the sync of their progress to the class.
 *
 * - On sign-in, the class first finds out whose saved work this browser holds (claim.ts). Work saved before the
 *   student signed in is theirs only if they say so. Work that belongs to someone else is set aside for them.
 * - Then this browser's progress and the class copy are merged (merge.ts) and shown, and whatever the class is
 *   missing goes to it in one write: the course, every campaign module the student got further in, and a record
 *   of anything brought in from outside the account (imports.ts).
 * - After that, Intro to Python and campaign changes go through one save queue (save-queue.ts): at most one write
 *   every 40 seconds, and at once when the tab is hidden or closed, or the student signs out.
 * - Signing out first sends whatever this browser holds that the class may lack (other tabs' work too). Once all of
 *   it got through, this browser is cleared, so the next student on a shared computer starts fresh.
 * - While the sync runs, the student also sees their teacher's marks (adjustments/{uid}, live). Marks are only shown:
 *   they never go into this browser's progress or the class copy, so the teacher's Undo always takes them away.
 *
 * Reading saves needs their format checks (zod), and so does the progress file. Those load only once they are
 * needed (claim.ts, transfer.ts), so pages don't carry them.
 */
import { useSyncExternalStore } from "react";
import { browserStorageFrozen, freezeBrowserStorage } from "../browser-freeze";
import type { CourseProgress } from "../course/contracts";
import {
  clearCourseMarks,
  NO_MARKS,
  normalizeCampaignMarks,
  normalizeMarks,
  setCourseMarks,
  type CampaignMarks,
} from "../course/marks";
import {
  PROGRESS_KEY,
  flushCourseProgress,
  getCourseProgress,
  parseProgress,
  replaceCourseProgress,
  subscribeCourseProgress,
} from "../course/progress";
import type { UnitName } from "../course/progress-summary";
import { download } from "../download";
import type { CampaignModuleOutline } from "../lesson/position";
import {
  courseFields,
  joinClassroom,
  readOwnProgress,
  saveOwnProgress,
  signInMessage,
  signInWithSchoolGoogle,
  signOutOfClass,
  watchAdjustments,
  watchSignIn,
  type CampaignRow,
  type Identity,
  type ProgressDoc,
} from "./client";
import { cloudEnabled } from "./config";
import {
  forgetPendingImport,
  importAddsWork,
  importId,
  importRecord,
  importsAfter,
  importsToDrop,
  readPendingImport,
  rememberPendingImport,
  type ImportRecord,
  type ImportSource,
} from "./imports";
import { isEmptyCourseProgress, mergeCourseProgress } from "./merge";
import {
  OWNER_KEY,
  SET_ASIDE_KEY,
  UNSENT_KEY,
  clearOwner,
  clearStudentStorage,
  isReloadSignal,
  pageOutOfDate,
  readOwner,
  setOwner,
  tellOtherTabsToReload,
  unsentText,
} from "./owner";
import {
  afterSave,
  createSaveQueue,
  nextCampaignRow,
  saveBody,
  type CampaignRowInput,
  type SavePatch,
  type SaveQueue,
} from "./save-queue";

export type Placement = { classroomId: string; classroomName: string; joinCode: string };

/** The question asked when this browser holds saved work nobody has claimed. `text` says what the work is. */
export type ClaimQuestion = { kind: "local" | "set-aside"; bundleId?: string; text: string };

export type CloudState = {
  /** "claim": signed in, waiting for the student to say whether this browser's saved work is theirs. */
  status: "off" | "loading" | "signed-out" | "signed-in" | "claim";
  identity: Identity | null;
  placement: Placement;
  /**
   * The student's class document: as it was at sign-in, plus every save since. Campaign rows are added as soon as
   * they are queued, so a Player that opens later sees the latest place.
   */
  saved: ProgressDoc | null;
  /** How the class saves are going. "off": none go out from this page (the class copy couldn't load). */
  sync: "off" | "idle" | "pending" | "saving" | "saved" | "failed";
  /** When the last save reached the class (milliseconds since 1970). */
  savedAt?: number;
  /** Something the student should read, e.g. the account can't save to a class. */
  notice: string;
  /** While status is "claim": what to ask. */
  claim: ClaimQuestion | null;
  /**
   * The teacher's campaign marks for the signed-in student (their course marks are in course/marks.ts). Empty until
   * the sync runs, for accounts that aren't students, and when the marks can't be read.
   */
  marks: { campaign: CampaignMarks };
};

/** What the layout sends every page: the campaign's modules and Intro to Python's units, in outline. */
export type Outlines = { campaign: readonly CampaignModuleOutline[]; units: readonly UnitName[] };

const NO_PLACEMENT: Placement = { classroomId: "", classroomName: "", joinCode: "" };
const NO_SESSION_MARKS: CloudState["marks"] = { campaign: NO_MARKS };
/** How long Sign out waits for the last save before it asks the student what to do. */
export const SIGN_OUT_WAIT_MS = 8000;
/** A save with no answer for this long shows as not saved yet. Offline, it waits for the internet without failing. */
export const SLOW_SAVE_MS = 15_000;
/** sessionStorage: a notice to show after the page reloads (this tab only). */
export const NOTICE_KEY = "emberkeep-notice";
/** Shown when the class's rules turn saves away (for example, new rules aren't deployed yet). */
const SAVES_REFUSED =
  "Your class isn't taking saves right now. Your work is safe on this computer. Tell your teacher.";
const UNSAVED_AT_SIGN_OUT =
  "Your latest work isn't saved to your class yet. Check the internet, then try again. " +
  "If you sign out anyway, your work stays on this computer.";
const REFUSED_AT_SIGN_OUT =
  "Your class isn't taking saves right now. If you sign out anyway, your work stays on this computer.";
export const SIGNED_OUT_NOTICE = "Signed out. Your work is saved to your class.";
export const NOT_MINE_NOTICE = "OK. It stays on this computer for the student it belongs to.";
const NO_STORAGE = "This browser isn't letting the site use its storage, so there is no saved work here.";
/** Part of the site's code didn't download (often: the site changed while the page was open). */
const DIDNT_LOAD = "Part of this page didn't load. Reload the page, then try again.";
const NOT_SAVING = "This page isn't saving to your class right now. Reload the page, then try again.";

let state: CloudState = {
  status: cloudEnabled ? "loading" : "off",
  identity: null,
  placement: NO_PLACEMENT,
  saved: null,
  sync: "idle",
  notice: "",
  claim: null,
  marks: NO_SESSION_MARKS,
};
const listeners = new Set<() => void>();
let started = false;
/** The signed-in student's save queue, from the start of their sync until they sign out. */
let queue: SaveQueue | null = null;
let stopSync: (() => void) | null = null;
/** The course text the class has, so an unchanged course isn't sent again. */
let lastCourseText = "";
/**
 * True once the class has the student's document. Saves then leave the class fields out, so the document keeps its
 * class: another tab may have joined one that this tab doesn't know about, and must not be undone from here.
 */
let classHasDoc = false;
/** Page code with saves of its own (the Player's typed code). They run first whenever saves go out at once. */
const flushHooks = new Set<() => void>();
/** A join on its way. Saves wait for it, so they carry the new class and can't put the old one back. */
let joining: Promise<unknown> = Promise.resolve();
/**
 * The versions of the class copy of Intro to Python (`courseUpdatedAt`, "" for none) that this browser's progress is
 * built on: the one read at sign-in (merged in), and each one this page sent since, whether or not it got through.
 * "Sign out anyway" leaves them with the work (UNSENT_KEY), so the work can later tell whether it is newer than
 * the class copy.
 */
let classCopies: string[] = [];
/** The account whose saves this page read when it opened, or set itself since. See pageOutOfDate. */
let pageOwner: string | null = null;
/** Counts sign-in changes. Work for an older one stops when it sees the count has moved on. */
let identityRun = 0;
/** The sign-in a claim question belongs to, for when the student answers it. */
let claimContext: SignInContext | null = null;
/**
 * The import record that goes in the next write, with the old records that write drops. `refused` is set once a
 * write carrying it was turned away: see writePatch.
 */
let pendingImport: { id: string; record: ImportRecord; drop: string[]; refused?: boolean } | null = null;
/** A notice carried over a reload (see NOTICE_KEY), shown once. */
let carriedNotice = "";
/** The live watch on the signed-in student's marks (watchMarks). */
let marksWatch: { uid: string; stop: () => void } | null = null;

let outlines: Outlines | null = null;
let outlinesArrived: (value: Outlines) => void = () => undefined;
const outlinesReady = new Promise<Outlines>((resolve) => {
  outlinesArrived = resolve;
});

type SignInContext = { run: number; identity: Identity; saved: ProgressDoc | null; placement: Placement };
type ClaimLib = typeof import("./claim");

/** Reading saves needs zod, so this loads only once a student signs in (not on every page for everyone). */
function loadClaim(): Promise<ClaimLib> {
  return import("./claim");
}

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

/** This tab's own storage, kept over a reload. */
function tabStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : (window.sessionStorage ?? null);
  } catch {
    return null;
  }
}

function carryNotice(text: string) {
  try {
    tabStorage()?.setItem(NOTICE_KEY, text);
  } catch {
    // No tab storage: the page still reloads, without the note.
  }
}

function takeCarriedNotice(): string {
  const text = carriedNotice;
  carriedNotice = "";
  return text;
}

/**
 * The campaign and course outlines, from the layout (AccountBar hands them over as it renders). The sign-in waits
 * for them before it reads any saves.
 */
export function provideOutlines(campaign: readonly CampaignModuleOutline[], units: readonly UnitName[]): void {
  // The server render runs this too. The sign-in only runs in the browser, so the server keeps nothing.
  if (outlines || typeof window === "undefined") return;
  outlines = { campaign, units };
  outlinesArrived(outlines);
}

/** Starts a fresh page. Nothing this page still holds may be saved in the browser before it goes. */
function reloadPage() {
  freezeBrowserStorage();
  window.location.reload();
}

/** Starts every tab of the site fresh, after this browser's saves were cleared or changed under them. */
function reloadEveryTab(store: Storage) {
  tellOtherTabsToReload(store);
  reloadPage();
}

function courseText(progress: CourseProgress): string {
  return JSON.stringify(progress);
}

/** The class copy of Intro to Python, or null when the class has none. */
function classCourse(saved: ProgressDoc | null): CourseProgress | null {
  return saved?.course ? parseProgress(saved.course) : null;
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

/** Lets page code put its own waiting saves in the queue (see beforeCloudFlush). */
function runFlushHooks() {
  for (const hook of [...flushHooks]) {
    try {
      hook();
    } catch (error) {
      console.error("Could not add a save before sending.", error);
    }
  }
}

/** Waits for every join, including one that starts while this waits. */
async function joinsSettled(): Promise<void> {
  let current: Promise<unknown>;
  do {
    current = joining;
    await current;
  } while (current !== joining);
}

/** Remembers a version of the class copy this page sends (see classCopies). The newest few are enough. */
function noteClassCopy(updatedAt: string | undefined) {
  classCopies = [...classCopies.filter((copy) => copy !== (updatedAt ?? "")), updatedAt ?? ""].slice(-20);
}

/** The Intro to Python progress saved in this browser (what an import adds to). */
function browserCourse(store: Storage): CourseProgress {
  try {
    return parseProgress(store.getItem(PROGRESS_KEY));
  } catch {
    return parseProgress(null);
  }
}

function dropPendingImport(record: typeof pendingImport) {
  if (!record || pendingImport !== record) return;
  pendingImport = null;
  forgetPendingImport(tabStorage());
}

/**
 * Sends one write from the queue: the course (only if the class copy is behind), every waiting campaign row, and an
 * import record when one is waiting. Resolves false when there was nothing to send.
 */
async function writePatch(identity: Identity, patch: SavePatch, live: () => boolean): Promise<boolean> {
  await joinsSettled();
  if (!live()) throw new Error("This save belongs to a student who signed out.");
  const progress = patch.course ? getCourseProgress() : null;
  const text = progress ? courseText(progress) : lastCourseText;
  const body = saveBody(patch, text, lastCourseText, new Date().toISOString());
  const record = pendingImport;
  if (!body && !record) return false;
  const course = body?.course && progress ? courseFields(progress) : null;
  const fields: Partial<ProgressDoc> = { ...(course ?? {}) };
  if (body?.campaign) fields.campaign = body.campaign;
  if (record) fields.imports = { [record.id]: record.record };
  if (!classHasDoc) {
    // Another tab may have made the document since this tab looked (by joining a class). Its class must stay.
    const fresh = await readOwnProgress(identity.uid);
    if (!live()) throw new Error("This save belongs to a student who signed out.");
    if (fresh) classHasDoc = true;
    // A join that started during the read has a class of its own. This save must not undo it.
    await joinsSettled();
    if (!live()) throw new Error("This save belongs to a student who signed out.");
  }
  const sendsClass = !classHasDoc;
  if (course) noteClassCopy(course.courseUpdatedAt);
  try {
    await saveOwnProgress(identity, sendsClass ? state.placement : null, fields, record?.drop ?? []);
  } catch (error) {
    if (live() && errorCode(error) === "permission-denied") {
      // The document may be gone (a teacher can remove it). The next try sends the class too, so it can be made again.
      classHasDoc = false;
      // Rules from before import records turn the whole save away. The work matters more than the record of it, so
      // the record goes once it is clear the rules are why: refused with the class sent, or refused a second time.
      // (Refused once without the class, the document may just be gone, and the next try will make it.)
      if (record && (sendsClass || record.refused)) dropPendingImport(record);
      else if (record) record.refused = true;
    }
    throw error;
  }
  if (!live()) return true;
  classHasDoc = true;
  if (course) lastCourseText = text;
  dropPendingImport(record);
  const doc = knownDoc(identity);
  const saved: ProgressDoc = {
    ...doc,
    ...(course ?? {}),
    ...state.placement,
    campaign: afterSave(doc.campaign, body?.campaign),
  };
  if (record) saved.imports = importsAfter(doc.imports, record, record.drop);
  set({ saved });
  return true;
}

/** The save queue for a student, and the events that send it at once. */
function startQueue(identity: Identity): SaveQueue {
  stopSync?.();
  let live = true;
  let slow: ReturnType<typeof setTimeout> | undefined;
  const saves = createSaveQueue({
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    write: (patch) => writePatch(identity, patch, () => live),
    onStatus: (sync, info) => {
      if (!live) return;
      clearTimeout(slow);
      if (sync === "saving") {
        // Offline, the write waits for the internet without failing. The student should know it isn't saved yet.
        slow = setTimeout(() => {
          if (live && state.sync === "saving") set({ sync: "failed" });
        }, SLOW_SAVE_MS);
      }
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

  // Another tab's changes are read in here too, but that tab sends them. Sending them again would double the writes.
  const unsubscribe = subscribeCourseProgress((fromOtherTab) => {
    if (!fromOtherTab) saves.queueCourse();
  });
  // Page code's waiting saves (the Player's typed code) go in first, whichever event listener runs first.
  const flushAtOnce = () => {
    runFlushHooks();
    void saves.flushNow();
  };
  const onVisibility = () => {
    if (document.visibilityState === "hidden") flushAtOnce();
  };
  const onOnline = () => {
    if (saves.pending()) void saves.flushNow();
  };
  window.addEventListener("pagehide", flushAtOnce);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("online", onOnline);
  stopSync = () => {
    live = false;
    clearTimeout(slow);
    saves.stop();
    unsubscribe();
    window.removeEventListener("pagehide", flushAtOnce);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("online", onOnline);
    if (queue === saves) queue = null;
    pendingImport = null;
    stopSync = null;
  };
  return saves;
}

/**
 * Shows the teacher's marks for this student and keeps them up to date (one read now, one per change). They are only
 * shown: nothing here writes them anywhere. Marks that can't be read (rules without marks yet, no internet) mean the
 * student just sees their own work.
 */
function watchMarks(identity: Identity) {
  if (!identity.student || marksWatch?.uid === identity.uid) return;
  stopMarks();
  let live = true;
  let unsubscribe: (() => void) | null = null;
  const watch = {
    uid: identity.uid,
    stop: () => {
      live = false;
      unsubscribe?.();
    },
  };
  marksWatch = watch;
  // After an error no more changes come, so the next sign-in sync may try again.
  const noMarks = () => {
    if (!live) return;
    if (marksWatch === watch) marksWatch = null;
    clearCourseMarks();
    if (state.marks !== NO_SESSION_MARKS) set({ marks: NO_SESSION_MARKS });
  };
  watchAdjustments(
    identity.uid,
    (doc) => {
      if (!live) return;
      setCourseMarks(normalizeMarks(doc?.course));
      const campaign = normalizeCampaignMarks(doc?.campaign);
      set({ marks: campaign === NO_MARKS ? NO_SESSION_MARKS : { campaign } });
    },
    noMarks,
  ).then(
    (stop) => {
      if (live) unsubscribe = stop;
      else stop();
    },
    noMarks,
  );
}

/** Stops showing marks: signed out, someone else signed in, or it isn't settled yet whose work this browser holds. */
function stopMarks() {
  marksWatch?.stop();
  marksWatch = null;
  clearCourseMarks();
  if (state.marks !== NO_SESSION_MARKS) set({ marks: NO_SESSION_MARKS });
}

/**
 * Starts the student's sync once it is settled whose work this browser holds. Everything the class is missing goes
 * in ONE write right away: the merged course, each campaign module this browser got further in (even ones the
 * student doesn't open today), and, when work came in from outside the account, a record of it. That record is made
 * here for work from before sign-in (`fromThisComputer`), or was made before a reload (a file, set-aside work) and
 * waits in this tab. A plain sign-in by the same student records nothing.
 */
async function beginSync(context: SignInContext, fromThisComputer = false): Promise<void> {
  const { run, identity, saved, placement } = context;
  const [claim, { campaign }] = await Promise.all([loadClaim(), outlinesReady]);
  if (run !== identityRun || browserStorageFrozen()) return;
  const tab = tabStorage();
  const waiting = readPendingImport(tab, identity.uid);

  const local = getCourseProgress();
  const remote = classCourse(saved);
  const merged = remote ? mergeCourseProgress(local, remote) : local;
  if (courseText(merged) !== courseText(local)) replaceCourseProgress(merged);
  lastCourseText = remote ? courseText(remote) : "";
  const courseBehind = courseText(merged) !== lastCourseText && !(remote === null && isEmptyCourseProgress(merged));

  classCopies = [remote ? (saved?.courseUpdatedAt ?? "") : ""];

  const store = storage();
  const toSend = store ? claim.campaignRowsToSend(store, campaign, saved?.campaign) : {};
  const ahead = store ? claim.campaignRowsAhead(store, campaign, saved?.campaign) : {};
  const rows: Record<string, CampaignRowInput> = {};
  for (const [moduleId, position] of Object.entries(toSend)) {
    const next = nextCampaignRow(saved?.campaign?.[moduleId], position);
    if (next) rows[moduleId] = next;
  }
  const sending = Object.keys(rows).length;
  // Only modules this browser got further in count for an import record (code at the same place isn't new work).
  const moved = Object.keys(rows).filter((moduleId) => moduleId in ahead).length;

  let toRecord: typeof pendingImport = null;
  if (waiting) {
    // Sent even when the class has the work by now: another of the student's tabs may have sent it first.
    const id = importId(waiting.record.at);
    if (saved?.imports?.[id]) forgetPendingImport(tab);
    else toRecord = { id, record: waiting.record, drop: importsToDrop(saved?.imports, id) };
  } else if (fromThisComputer && (courseBehind || moved > 0)) {
    const at = new Date().toISOString();
    const record = importRecord({ source: "this-computer", at, before: remote, after: merged, campaign: moved });
    const id = importId(at);
    if (importAddsWork(record)) {
      toRecord = { id, record, drop: importsToDrop(saved?.imports, id) };
      // Kept in this tab too: if the page reloads before the write gets through, the sync after it still sends it.
      rememberPendingImport(tab, { uid: identity.uid, record });
    }
  }

  // The class's copy as it will be after this write, known before the Player looks: it then finds itself level
  // with the class and doesn't send the same place again.
  let known = saved;
  if (sending > 0) {
    const updatedAt = new Date().toISOString();
    const doc = saved ?? { uid: identity.uid, displayName: identity.displayName, email: identity.email, ...placement };
    const sent = Object.fromEntries(Object.entries(rows).map(([moduleId, row]) => [moduleId, { ...row, updatedAt }]));
    known = { ...doc, campaign: { ...doc.campaign, ...sent } };
  }
  claimContext = null;
  // The queue is there before the Player hears the student is signed in, so nothing it queues is dropped.
  const saves = startQueue(identity);
  pendingImport = toRecord;
  set({
    status: "signed-in",
    identity,
    placement,
    saved: known,
    sync: "idle",
    savedAt: undefined,
    notice: takeCarriedNotice(),
    claim: null,
  });
  watchMarks(identity);
  // With nothing else behind, the record goes alone (the course is left out when the class has it).
  if (courseBehind || toRecord) saves.queueCourse();
  for (const [moduleId, row] of Object.entries(rows)) saves.queueCampaign(moduleId, row);
  // A write of its own, like a join: the class copy is behind now, not in 40 seconds.
  if (courseBehind || sending > 0 || toRecord) void saves.flushNow();
}

function changedSomething(result: { courseChanged: boolean; modules: string[]; extras: string[] }): boolean {
  return result.courseChanged || result.modules.length > 0 || result.extras.length > 0;
}

/**
 * Right before a reload that brings work into this browser (a file, set-aside work): what it adds over the class
 * copy (`saved`), kept in this tab over the reload so the sync after it sends the record. It is worked out now,
 * because after the reload another of the student's tabs may send the work first, and the class copy would then
 * show nothing new. An import that adds no work the teacher counts leaves no record.
 */
function rememberImport(
  claim: ClaimLib,
  store: Storage,
  identity: Identity,
  saved: ProgressDoc | null,
  campaign: Outlines["campaign"],
  own: CourseProgress,
  result: { course: CourseProgress; modules: string[] },
  source: ImportSource,
  fileOwner?: string,
): void {
  const remote = classCourse(saved);
  const withClass = (course: CourseProgress) => (remote ? mergeCourseProgress(course, remote) : course);
  // Counted over this browser's own work too (`own`, from before the import), not only the class copy: work the
  // student did here that is still on its way to the class didn't come from the import.
  const ahead = claim.campaignRowsAhead(store, campaign, saved?.campaign);
  const record = importRecord({
    source,
    at: new Date().toISOString(),
    before: withClass(own),
    after: withClass(result.course),
    campaign: result.modules.filter((moduleId) => moduleId in ahead).length,
    fileOwner,
  });
  // One still waiting from an earlier import is replaced: this one counts its work too (the class has neither).
  if (importAddsWork(record)) rememberPendingImport(tabStorage(), { uid: identity.uid, record });
}

/**
 * Brings back this student's own work, set aside on this computer when someone else signed in. The class copy
 * (read at this sign-in) is newer, so the set-aside work only fills what it lacks. True when it changed what this
 * browser holds (the page must then reload to show it); the sync after the reload sends it.
 */
function takeOwnBundle(claim: ClaimLib, store: Storage, context: SignInContext, campaign: Outlines["campaign"]) {
  const { identity, saved } = context;
  const bundle = claim.readBundles(store).find((item) => item.ownerUid === identity.uid);
  if (!bundle) return false;
  const own = browserCourse(store);
  const result = claim.takeBundle(store, bundle.id, campaign, classCourse(saved), saved?.courseUpdatedAt ?? "");
  if (!result || !changedSomething(result)) return false;
  rememberImport(claim, store, identity, saved, campaign, own, result, "set-aside");
  return true;
}

function cantClear(identity: Identity) {
  // This page still holds the last student's work. Nothing of it may be saved here again, before or after.
  freezeBrowserStorage();
  stopMarks();
  set({
    status: "signed-in",
    identity,
    placement: NO_PLACEMENT,
    saved: null,
    sync: "off",
    savedAt: undefined,
    notice: "This computer's saved work couldn't be cleared for you. Reload the page to try again.",
    claim: null,
  });
}

/**
 * This browser holds another student's work. It is set aside for them (they get it back when they sign in here
 * again), this student becomes the owner, and every tab reloads so nothing of the last student's is saved back.
 * This student's own set-aside work comes back after the reload, once their class copy is read (settleClaim).
 */
async function switchStudent(run: number, store: Storage, previous: string, identity: Identity): Promise<void> {
  const claim = await loadClaim();
  if (run !== identityRun || browserStorageFrozen() || readOwner(store) !== previous) return;
  // The last student's newest change may still be waiting in the course store. It belongs in their bundle.
  flushCourseProgress();
  // On a computer with a full set of bundles, this student's own is never the one that goes to make room.
  if (!claim.setAside(store, { ownerUid: previous, keepFor: identity.uid })) {
    try {
      clearStudentStorage(store);
    } catch {
      cantClear(identity);
      return;
    }
  }
  if (!setOwner(store, identity.uid)) {
    // The last student's name is still on this browser. After a reload, whatever is here would go aside as theirs.
    cantClear(identity);
    return;
  }
  pageOwner = identity.uid;
  reloadEveryTab(store);
}

function ask(context: SignInContext, claim: ClaimQuestion) {
  claimContext = context;
  // Marks belong on this student's own work. Until they say whose work this browser holds, none are shown.
  stopMarks();
  set({
    status: "claim",
    identity: context.identity,
    placement: context.placement,
    saved: context.saved,
    sync: "idle",
    savedAt: undefined,
    notice: takeCarriedNotice(),
    claim,
  });
}

/**
 * Settles whose work this browser holds before anything goes to the class: asks about unclaimed work, brings back
 * work set aside for this student, offers work set aside by nobody in particular. Then starts the sync.
 */
async function settleClaim(context: SignInContext): Promise<void> {
  const { run, identity } = context;
  const [claim, { campaign, units }] = await Promise.all([loadClaim(), outlinesReady]);
  if (run !== identityRun || browserStorageFrozen()) return;
  const store = storage();
  if (!store) {
    await beginSync(context);
    return;
  }
  flushCourseProgress();
  const owner = readOwner(store);
  if (pageOutOfDate(pageOwner, owner)) {
    reloadPage();
    return;
  }
  // Only unclaimed work needs reading: whose it is decides the rest.
  const work = owner ? null : claim.readBrowserWork(store, campaign);
  const decision = claim.decideClaim({ owner, uid: identity.uid, hasWork: work?.hasWork === true });
  if (decision === "switch" && owner) {
    // Another tab gave this browser to someone else while this one was signing in.
    await switchStudent(run, store, owner, identity);
    return;
  }
  if (decision === "ask-local" && work) {
    ask(context, { kind: "local", text: claim.workText(work, campaign, units) });
    return;
  }
  if (decision === "adopt") setOwner(store, identity.uid);
  pageOwner = identity.uid;

  // Work added just before a reload goes to the class first. Set-aside work can wait for the next sign-in.
  if (!readPendingImport(tabStorage(), identity.uid)) {
    if (takeOwnBundle(claim, store, context, campaign)) {
      reloadEveryTab(store);
      return;
    }
    const worthAsking = claim
      .readBundles(store)
      .filter((bundle) => claim.readBrowserWork(claim.bundleStore(bundle), campaign).hasWork);
    const offer = claim.bundleFor(identity.uid, worthAsking);
    if (offer && !offer.owned) {
      const work = claim.readBrowserWork(claim.bundleStore(offer.bundle), campaign);
      ask(context, { kind: "set-aside", bundleId: offer.bundle.id, text: claim.workText(work, campaign, units) });
      return;
    }
  }
  await beginSync(context);
}

async function onIdentity(identity: Identity | null) {
  const run = ++identityRun;
  claimContext = null;
  try {
    await identityChanged(run, identity);
  } catch (error) {
    // Most likely a part of the site's code that didn't download (the site changed while this page was open).
    console.error("The class sign-in couldn't finish.", error);
    if (run !== identityRun) return;
    stopSync?.();
    stopMarks();
    set({
      status: identity ? "signed-in" : "signed-out",
      identity,
      placement: NO_PLACEMENT,
      saved: null,
      sync: "off",
      savedAt: undefined,
      notice: DIDNT_LOAD,
      claim: null,
    });
  }
}

async function identityChanged(run: number, identity: Identity | null) {
  if (!identity) {
    stopSync?.();
    stopMarks();
    set({
      status: "signed-out",
      identity: null,
      placement: NO_PLACEMENT,
      saved: null,
      sync: "idle",
      savedAt: undefined,
      notice: takeCarriedNotice(),
      claim: null,
    });
    return;
  }
  if (!identity.student) {
    // A teacher who isn't a student has no marks of their own.
    stopSync?.();
    stopMarks();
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
      claim: null,
    });
    return;
  }
  // Saves still waiting for someone else can't go out under this account (the rules would refuse them). Their marks
  // aren't this student's either.
  if (state.identity?.uid !== identity.uid) {
    stopSync?.();
    stopMarks();
  }
  if (browserStorageFrozen()) return;
  const store = storage();
  const owner = store ? readOwner(store) : null;
  // Another tab switched this browser to someone else after this page opened. This page still holds the last
  // student's work, and must not save it.
  if (pageOutOfDate(pageOwner, owner)) {
    reloadPage();
    return;
  }
  // Another student's work goes aside first, even if the class copy can't load: this student mustn't build on it.
  if (store && owner && owner !== identity.uid) {
    await switchStudent(run, store, owner, identity);
    return;
  }
  let saved: ProgressDoc | null = null;
  try {
    saved = await readOwnProgress(identity.uid);
  } catch {
    if (run !== identityRun) return;
    // No saves start: they could write over class work this browser never saw. Nothing is claimed either.
    set({
      status: "signed-in",
      identity,
      placement: NO_PLACEMENT,
      saved: null,
      sync: "off",
      savedAt: undefined,
      notice:
        "Your class progress couldn't load. Your work still saves on this computer. Reload the page to try again.",
      claim: null,
    });
    return;
  }
  if (run !== identityRun) return;
  classHasDoc = saved !== null;
  const placement: Placement = saved
    ? { classroomId: saved.classroomId ?? "", classroomName: saved.classroomName ?? "", joinCode: saved.joinCode ?? "" }
    : NO_PLACEMENT;
  await settleClaim({ run, identity, saved, placement });
}

/**
 * The student's answer to the claim question. Returns an error message, or "". Some answers reload the page:
 * "No" on work from before sign-in (it is set aside for whoever it belongs to), and "Yes" on set-aside work (it is
 * added to this browser, then the page starts fresh with it).
 */
export async function answerClaim(yes: boolean): Promise<string> {
  const context = claimContext;
  const question = state.claim;
  if (state.status !== "claim" || !context || !question || context.run !== identityRun) return "";
  try {
    return await answer(context, question, yes);
  } catch (error) {
    console.error("The answer couldn't be saved.", error);
    return DIDNT_LOAD;
  }
}

async function answer(context: SignInContext, question: ClaimQuestion, yes: boolean): Promise<string> {
  const { identity } = context;
  const [claim, { campaign }] = await Promise.all([loadClaim(), outlinesReady]);
  if (claimContext !== context || browserStorageFrozen()) return "";
  const store = storage();
  if (!store) {
    await beginSync(context);
    return "";
  }
  if (question.kind === "local") {
    if (yes) {
      setOwner(store, identity.uid);
      pageOwner = identity.uid;
      await beginSync(context, true);
      return "";
    }
    flushCourseProgress();
    if (!claim.setAside(store, { declinedBy: [identity.uid] })) {
      // No room to keep it. It still mustn't go into this student's account.
      try {
        clearStudentStorage(store);
      } catch {
        return "This computer's saved work couldn't be moved. Reload the page, then try again.";
      }
    }
    // If this doesn't save, nothing is lost: after the reload this browser is empty, and the student gets it then.
    setOwner(store, identity.uid);
    pageOwner = identity.uid;
    carryNotice(NOT_MINE_NOTICE);
    reloadEveryTab(store);
    return "";
  }
  const bundleId = question.bundleId ?? "";
  if (yes) {
    flushCourseProgress();
    // The student's class copy is newer than work left on a computer: the bundle only fills what it lacks.
    const own = browserCourse(store);
    const updatedAt = context.saved?.courseUpdatedAt ?? "";
    const result = claim.takeBundle(store, bundleId, campaign, classCourse(context.saved), updatedAt);
    if (!result) return "That work couldn't be added on this computer. Try again, or tell your teacher.";
    if (changedSomething(result)) {
      rememberImport(claim, store, identity, context.saved, campaign, own, result, "set-aside");
      reloadEveryTab(store);
      return "";
    }
    // Nothing in it that this browser didn't have: no reload, nothing to record.
    await beginSync(context);
    return "";
  }
  claim.declineBundle(store, bundleId, identity.uid);
  await beginSync(context);
  return "";
}

/** Starts watching sign-in (once per page). Safe to call from every component that needs the session. */
export function startCloud(): void {
  if (started || !cloudEnabled || typeof window === "undefined") return;
  started = true;
  const store = storage();
  pageOwner = store ? readOwner(store) : null;
  const tab = tabStorage();
  try {
    carriedNotice = tab?.getItem(NOTICE_KEY) ?? "";
    tab?.removeItem(NOTICE_KEY);
  } catch {
    carriedNotice = "";
  }
  // Another tab cleared or moved this browser's saves, and is reloading. What this page holds is from before.
  window.addEventListener("storage", (event) => {
    if (browserStorageFrozen()) return;
    if (isReloadSignal(event) || (event.key === OWNER_KEY && pageOutOfDate(pageOwner, event.newValue))) {
      reloadPage();
      return;
    }
    // Another tab answered this tab's question: the saved work is this student's now.
    if (event.key === OWNER_KEY && state.status === "claim" && event.newValue === state.identity?.uid) {
      void onIdentity(state.identity);
    }
    // Another tab answered "No" about set-aside work. This tab asks again only about what is still unanswered.
    if (event.key === SET_ASIDE_KEY && state.status === "claim" && state.claim?.kind === "set-aside") {
      void onIdentity(state.identity);
    }
  });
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
 * Before "Sign out anyway": notes that this browser holds work the class doesn't have, and which class copies it was
 * built on (UNSENT_KEY). If someone else signs in here before this student comes back, the work is set aside, and
 * when it comes back it can tell it is newer than the class copy (claim.ts, takeBundle).
 */
function markUnsent(uid: string) {
  const store = storage();
  if (!store || browserStorageFrozen() || readOwner(store) !== uid) return;
  try {
    store.setItem(UNSENT_KEY, unsentText(uid, classCopies));
  } catch {
    // No room: the work still stays here. Brought back later, the class copy's code wins where both have some.
  }
}

/**
 * After a sign-out with everything saved: the class has the work, so this browser is cleared and has no owner.
 * The next person on this computer starts fresh, and anything played signed out is asked about at the next sign-in.
 */
function clearThisComputer(uid: string) {
  const store = storage();
  if (!store || browserStorageFrozen() || readOwner(store) !== uid) return;
  try {
    clearStudentStorage(store);
  } catch {
    return; // still this student's: it syncs the next time they sign in here
  }
  clearOwner(store);
  carryNotice(SIGNED_OUT_NOTICE);
  reloadEveryTab(store);
}

/**
 * The last save before signing out, which clears this browser. It carries everything this browser holds that the
 * class may not have, not only what this tab queued: each of the student's other tabs queues only its own changes,
 * and those queues stop as soon as this tab signs out. True when all of it got through.
 */
async function sendEverything(saves: SaveQueue): Promise<boolean> {
  try {
    const [claim, { campaign }] = await Promise.all([loadClaim(), outlinesReady]);
    if (queue !== saves) return false;
    // Left out when it is what the class has (see writePatch). A fresh browser's empty course isn't worth a document.
    if (lastCourseText || !isEmptyCourseProgress(getCourseProgress())) saves.queueCourse();
    const store = storage();
    // Code typed at the place the class has counts too: after this, it is cleared from this browser.
    const toSend = store ? claim.campaignRowsToSend(store, campaign, state.saved?.campaign) : {};
    for (const [moduleId, position] of Object.entries(toSend)) {
      const next = nextCampaignRow(savedCampaign(moduleId), position);
      if (next) saves.queueCampaign(moduleId, next);
    }
  } catch (error) {
    console.error("Could not gather the last saves.", error);
    return false;
  }
  // Code the Player is still holding goes in last: it is newer than the place saved in this browser.
  runFlushHooks();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), SIGN_OUT_WAIT_MS);
  });
  const done = await Promise.race([saves.flushNow(), gaveUp]);
  clearTimeout(timer);
  return done && queue === saves;
}

/**
 * Sends the last saves, then signs out and clears this browser (the class has everything). When the saves can't
 * get through (no internet, or the class refuses them), it doesn't sign out: `unsaved` is true and the student can
 * choose to sign out anyway. Then this browser keeps the work, and it goes to the class the next time that student
 * signs in here.
 */
export async function signOut(anyway = false): Promise<{ message: string; unsaved: boolean }> {
  const saves = queue;
  const identity = state.identity;
  let saved = false;
  if (!anyway && saves) {
    const done = await sendEverything(saves);
    if (!done) {
      // When the class refuses saves, the internet isn't the problem.
      return { message: state.notice === SAVES_REFUSED ? REFUSED_AT_SIGN_OUT : UNSAVED_AT_SIGN_OUT, unsaved: true };
    }
    saved = true;
  }
  if (anyway && saves && identity?.student) markUnsent(identity.uid);
  try {
    await signOutOfClass();
  } catch {
    return { message: "Sign-out didn't work. Try again.", unsaved: false };
  }
  stopMarks();
  if (saved && identity?.student) clearThisComputer(identity.uid);
  return { message: "", unsaved: false };
}

/** Sends every save that is waiting, at once. The Player calls this when the tab is hidden or closed. */
export function flushCloudSaves(): Promise<boolean> {
  if (!queue) return Promise.resolve(true);
  runFlushHooks();
  return queue.flushNow();
}

/**
 * Runs `hook` right before saves go out at once (tab hidden, page closing, sign-out), so whatever it queues goes in
 * that same write. The Player uses it for code it is still holding back. Returns the undo.
 */
export function beforeCloudFlush(hook: () => void): () => void {
  flushHooks.add(hook);
  return () => {
    flushHooks.delete(hook);
  };
}

/** Puts the signed-in student in a class by its join code. Returns an error message, or "" when it worked. */
export async function joinWithCode(code: string): Promise<string> {
  const { identity, placement } = state;
  if (!identity?.student) return "Sign in with your school account first.";
  if (state.status === "claim") return "First answer the question about the saved work on this computer.";
  const saves = queue;
  // The join write carries the course when the class copy is behind, so that doesn't cost a second write.
  // Without a running sync (the class copy didn't load), the course isn't sent: it could be older than the class's.
  const progress = getCourseProgress();
  const text = courseText(progress);
  const course = saves && text !== lastCourseText ? courseFields(progress) : null;
  if (course) noteClassCopy(course.courseUpdatedAt);
  const attempt = (async () => {
    const result = await joinClassroom(identity, code, placement, course ?? {});
    if (state.identity?.uid !== identity.uid) return;
    if (result.wrote) {
      classHasDoc = true;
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
 * never waits on the internet. Does nothing for accounts that don't save to a class, or while the student hasn't
 * said whether this browser's saved work is theirs.
 */
export function queueCampaign(moduleId: string, row: CampaignRowInput): void {
  const { identity, status } = state;
  const saves = queue;
  if (status !== "signed-in" || !identity?.student || !saves) return;
  const next = nextCampaignRow(savedCampaign(moduleId), row);
  if (!next) return;
  const doc = knownDoc(identity);
  // Saved here at once, so a Player that opens now sees this place, before the write goes out.
  const updatedAt = new Date().toISOString();
  set({ saved: { ...doc, campaign: { ...doc.campaign, [moduleId]: { ...next, updatedAt } } } });
  saves.queueCampaign(moduleId, next);
}

/* ------------------------------------------------------------------------------------------------ */
/* The progress file                                                                                 */
/* ------------------------------------------------------------------------------------------------ */

/**
 * True once it is settled that this browser's saved work is the signed-in student's and their sync runs. Until then
 * (a question open, the class copy not loaded, the last student's work not cleared) it may be someone else's.
 */
function workIsTheirs(): boolean {
  const { identity, status, sync } = state;
  return status === "signed-in" && identity?.student === true && sync !== "off";
}

/** The student a progress file made now belongs to: the signed-in student, or nobody. */
function fileStudent(): { name: string; email: string } | null {
  const { identity } = state;
  return workIsTheirs() && identity ? { name: identity.displayName, email: identity.email } : null;
}

/** Saves a copy of this browser's saved work as a file. Returns an error message, or "". */
export async function downloadProgress(): Promise<string> {
  const store = storage();
  if (!store) return NO_STORAGE;
  flushCourseProgress();
  let transfer: typeof import("./transfer");
  try {
    transfer = await import("./transfer");
  } catch {
    return DIDNT_LOAD;
  }
  const { exportProgress, progressFileName } = transfer;
  const student = fileStudent();
  try {
    download(progressFileName(student?.name, new Date()), exportProgress(store, student), "application/json");
    return "";
  } catch {
    return "The file couldn't be made. Try again.";
  }
}

/**
 * Adds a progress file's work to the signed-in student's: into this browser first (nothing already here is lost),
 * then the page reloads and the sync sends what the class is missing, with a record of the file. A file from
 * someone else is added only if `confirmOther` says yes. Returns an error message, or "".
 */
export async function addProgressFile(text: string, confirmOther: (question: string) => boolean): Promise<string> {
  const { identity, status } = state;
  if (status !== "signed-in" || !identity?.student) return "Sign in with your school account first.";
  if (!workIsTheirs()) return NOT_SAVING;
  const store = storage();
  if (!store) return NO_STORAGE;
  let loaded: [typeof import("./transfer"), ClaimLib, Outlines];
  try {
    loaded = await Promise.all([import("./transfer"), loadClaim(), outlinesReady]);
  } catch {
    return DIDNT_LOAD;
  }
  const [transfer, claim, { campaign }] = loaded;
  const parsed = transfer.parseProgressFile(text);
  if (!parsed.ok) return parsed.error;
  const from = parsed.file.student;
  let fileOwner: string | undefined;
  if (from?.email && from.email !== identity.email) {
    if (!confirmOther(`This file is from ${from.name || from.email}. Add it to your account anyway?`)) return "";
    fileOwner = from.email;
  }
  if (state.identity?.uid !== identity.uid || !workIsTheirs() || browserStorageFrozen()) return "";
  flushCourseProgress();
  const own = browserCourse(store);
  const result = transfer.mergeIntoBrowser(store, parsed.file, campaign);
  if (!result) return "That file couldn't be added. This computer may be out of room for saved work.";
  if (!changedSomething(result)) return "That file has nothing that isn't already here.";
  rememberImport(claim, store, identity, state.saved, campaign, own, result, "file", fileOwner);
  reloadEveryTab(store);
  return "";
}
