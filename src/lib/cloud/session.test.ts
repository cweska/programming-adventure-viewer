import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CourseProgress } from "../course/contracts";
import { PROGRESS_KEY, emptyProgress, withExercise } from "../course/progress";
import { campaignOutline } from "../lesson/modules";
import { saveKey } from "../lesson/save-format";
import { SET_ASIDE_KEY } from "./claim";
import type { AdjustmentsDoc, Identity, ProgressDoc } from "./client";
import { MAX_IMPORTS, PENDING_IMPORT_KEY, importId, type ImportRecord } from "./imports";
import { OWNER_KEY, UNSENT_KEY } from "./owner";
import { exportProgress } from "./transfer";

/** The sign-in listener session.ts hands to watchSignIn, so a test can sign a student in. */
const auth = vi.hoisted(() => ({ listener: null as ((identity: Identity | null) => void) | null }));

/** Each watch session.ts starts on a student's marks, so a test can send it the teacher's document or an error. */
type MarksWatch = {
  uid: string;
  onDoc: (doc: AdjustmentsDoc | null) => void;
  onError: (error: unknown) => void;
  stop: () => void;
  stopped: boolean;
};
const marksFeed = vi.hoisted(() => ({ watches: [] as MarksWatch[] }));

vi.mock("./config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./config")>()),
  cloudEnabled: true,
}));

vi.mock("./client", () => ({
  courseFields: vi.fn((progress: unknown) => ({ course: JSON.stringify(progress) })),
  joinClassroom: vi.fn(),
  readOwnProgress: vi.fn(async () => null),
  saveOwnProgress: vi.fn(async () => undefined),
  signInMessage: vi.fn(() => ""),
  signInWithSchoolGoogle: vi.fn(async () => undefined),
  signOutOfClass: vi.fn(async () => undefined),
  watchAdjustments: vi.fn(
    async (uid: string, onDoc: MarksWatch["onDoc"], onError: MarksWatch["onError"]): Promise<() => void> => {
      const watch: MarksWatch = { uid, onDoc, onError, stopped: false, stop: () => (watch.stopped = true) };
      marksFeed.watches.push(watch);
      return watch.stop;
    },
  ),
  watchSignIn: vi.fn(async (listener: (identity: Identity | null) => void) => {
    auth.listener = listener;
    return () => undefined;
  }),
}));

type StorageEventLike = { key: string | null; newValue: string | null };

function memoryStorage(initial: Record<string, string>) {
  const values = new Map(Object.entries(initial));
  /** Every key written, in order. */
  const writes: string[] = [];
  return {
    values,
    writes,
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      writes.push(key);
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

/**
 * A page of the site in one tab: its storage (shared with the site's other tabs), its own tab storage (kept over a
 * reload), events, and reload.
 */
function openTab(initial: Record<string, string>, tabInitial: Record<string, string> = {}) {
  const storage = memoryStorage(initial);
  const listeners = new Map<string, Set<(event: StorageEventLike) => void>>();
  const page = {
    localStorage: storage,
    sessionStorage: memoryStorage(tabInitial),
    location: { reload: vi.fn() },
    addEventListener(type: string, listener: (event: StorageEventLike) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)?.add(listener);
    },
    removeEventListener(type: string, listener: (event: StorageEventLike) => void) {
      listeners.get(type)?.delete(listener);
    },
    /** What the browser does in this tab when another tab changes the shared storage. */
    storageEvent(event: StorageEventLike) {
      for (const listener of [...(listeners.get("storage") ?? [])]) listener(event);
    },
  };
  vi.stubGlobal("window", page);
  vi.stubGlobal("document", {
    visibilityState: "visible",
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  return page;
}

function student(uid: string): Identity {
  return { uid, email: `${uid}@school.org`, displayName: uid, student: true, teacher: false };
}

/** Lets the sign-in's waiting (the class copy, the save format) finish. */
async function settle() {
  for (let round = 0; round < 10; round += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

const UNITS = [{ id: "unit-1", order: 1, title: "Hello" }];

/** Fresh copies of the session and everything it shares state with, so no test leaks into the next. */
async function load() {
  vi.resetModules();
  const session = await import("./session");
  const owner = await import("./owner");
  const progress = await import("../course/progress");
  const marks = await import("../course/marks");
  const freeze = await import("../browser-freeze");
  const client = await import("./client");
  // Loaded here first, so the sign-in's own dynamic import of it is quick.
  const claim = await import("./claim");
  const { campaignOutline } = await import("../lesson/modules");
  const outline = campaignOutline();
  session.provideOutlines(outline, UNITS);
  return { session, owner, progress, marks, freeze, client, claim, outline };
}

async function avaWasHere() {
  const { progress, owner } = await load();
  return {
    [owner.OWNER_KEY]: "uid-ava",
    [progress.PROGRESS_KEY]: JSON.stringify(progress.withRead("u/ava")(progress.emptyProgress())),
    "emberkeep-autosave:emberkeep": "{}",
  };
}

describe("switching students in one browser", () => {
  beforeEach(() => {
    auth.listener = null;
    vi.clearAllMocks();
  });
  afterEach(() => {
    auth.listener?.(null);
    vi.unstubAllGlobals();
  });

  it("clears the last student's work, tells the other tabs, and reloads", async () => {
    const tab = openTab(await avaWasHere());
    const m = await load();
    m.session.startCloud();
    await settle();
    auth.listener?.(student("uid-ben"));
    await settle();

    expect(tab.location.reload).toHaveBeenCalledTimes(1);
    expect(m.freeze.browserStorageFrozen()).toBe(true);
    // Ava's work is set aside for her, under a key that isn't any student's.
    expect([...tab.localStorage.values.keys()].sort()).toEqual([m.owner.OWNER_KEY, m.claim.SET_ASIDE_KEY].sort());
    expect(tab.localStorage.getItem(m.owner.OWNER_KEY)).toBe("uid-ben");
    const [bundle] = m.claim.readBundles(tab.localStorage);
    expect(bundle.ownerUid).toBe("uid-ava");
    expect(Object.keys(bundle.keys).sort()).toEqual(["emberkeep-autosave:emberkeep", m.progress.PROGRESS_KEY].sort());
    // The other tabs heard it, and nothing of it is left behind.
    expect(tab.localStorage.writes).toContain(m.owner.RELOAD_TABS_KEY);
    expect(m.client.readOwnProgress).not.toHaveBeenCalled();
  });

  it("reloads a tab that another tab already switched, without saving the last student's work", async () => {
    const tab = openTab(await avaWasHere());
    const m = await load();
    // This tab opened with Ava's work, and has a change of hers still waiting to be saved.
    m.progress.markRead("u/ava-2");
    m.session.startCloud();
    await settle();

    // Ben signs in in another tab: it clears Ava's work and makes Ben the owner. This tab missed the event.
    m.owner.clearStudentStorage(tab.localStorage);
    tab.localStorage.values.set(m.owner.OWNER_KEY, "uid-ben");
    auth.listener?.(student("uid-ben"));
    await settle();

    expect(tab.location.reload).toHaveBeenCalledTimes(1);
    expect(m.client.readOwnProgress).not.toHaveBeenCalled();
    expect(m.session.cloudState().status).not.toBe("signed-in");
    m.progress.flushCourseProgress(); // the page closing
    expect(tab.localStorage.getItem(m.progress.PROGRESS_KEY)).toBeNull();
    expect(tab.localStorage.getItem(m.owner.OWNER_KEY)).toBe("uid-ben");
  });

  it("reloads when another tab clears this browser's work", async () => {
    const tab = openTab(await avaWasHere());
    const m = await load();
    m.session.startCloud();
    tab.storageEvent({ key: m.owner.RELOAD_TABS_KEY, newValue: null });
    expect(tab.location.reload).not.toHaveBeenCalled();
    tab.storageEvent({ key: m.owner.RELOAD_TABS_KEY, newValue: "1764672000000" });
    expect(tab.location.reload).toHaveBeenCalledTimes(1);
    expect(m.freeze.browserStorageFrozen()).toBe(true);
  });

  it("reloads when another tab gives this browser to someone else", async () => {
    const tab = openTab(await avaWasHere());
    const m = await load();
    m.session.startCloud();
    tab.storageEvent({ key: m.owner.OWNER_KEY, newValue: "uid-ava" });
    expect(tab.location.reload).not.toHaveBeenCalled();
    tab.storageEvent({ key: m.owner.OWNER_KEY, newValue: "uid-ben" });
    expect(tab.location.reload).toHaveBeenCalledTimes(1);
  });

  it("goes on in a tab that opened with nobody's work when another tab claimed it", async () => {
    const tab = openTab({});
    const m = await load();
    m.session.startCloud();
    await settle();
    tab.localStorage.values.set(m.owner.OWNER_KEY, "uid-ben");
    tab.storageEvent({ key: m.owner.OWNER_KEY, newValue: "uid-ben" });
    auth.listener?.(student("uid-ben"));
    await settle();

    expect(tab.location.reload).not.toHaveBeenCalled();
    expect(m.client.readOwnProgress).toHaveBeenCalledWith("uid-ben");
    expect(m.session.cloudState().status).toBe("signed-in");
  });

  it("goes on for the student whose work this browser already holds", async () => {
    const tab = openTab({ ...(await avaWasHere()) });
    const m = await load();
    m.session.startCloud();
    await settle();
    auth.listener?.(student("uid-ava"));
    await settle();

    expect(tab.location.reload).not.toHaveBeenCalled();
    expect(m.session.cloudState().status).toBe("signed-in");
    expect(tab.localStorage.getItem(m.progress.PROGRESS_KEY)).toContain("u/ava");
  });
});

/* ------------------------------------------------------------------------------------------------ */

function courseWith(...keys: string[]): CourseProgress {
  let progress = emptyProgress();
  for (const key of keys) progress = withExercise(key, (previous) => ({ ...previous, done: true }))(progress);
  return progress;
}

const EMBER = campaignOutline().find((module) => module.id === "emberkeep");
if (!EMBER) throw new Error("the Emberkeep warm-up should be in the campaign");
const EMBER_LESSON = EMBER.lessons[0];
const LAST_PART = EMBER_LESSON.beats.length - 1;
if (LAST_PART <= 3) throw new Error("the Emberkeep warm-up should have more than four parts");

/** Emberkeep's save, at a part (0 = the start, where every module opened once is saved). */
function emberSave(part: number): string {
  const beatId = EMBER_LESSON.beats[part];
  return JSON.stringify({
    version: 1,
    moduleId: "emberkeep",
    lessonId: EMBER_LESSON.id,
    beatId,
    reachedBeatId: beatId,
    frontierBeatId: beatId,
    completed: false,
    passed: [],
    code: {},
    savedAt: "2026-12-01T10:00:00.000Z",
  });
}

/** Emberkeep's save at a part, with code typed there, saved at `savedAt`. */
function emberSaveWithCode(part: number, code: string, savedAt: string): string {
  const beatId = EMBER_LESSON.beats[part];
  return JSON.stringify({ ...JSON.parse(emberSave(part)), code: { [beatId]: code }, savedAt });
}

/** One task done in Intro to Python, and Emberkeep at part 4: work, saved in this browser. */
function workedHere(): Record<string, string> {
  return { [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")), [saveKey("emberkeep")]: emberSave(3) };
}

/** An import record made at minute `minute` of 10:00 on Dec 2, under the id the session gives it. */
function pastImport(minute: number): [string, ImportRecord] {
  const at = `2026-12-02T10:${String(minute).padStart(2, "0")}:00.000Z`;
  return [importId(at), { at, source: "file", tasksDone: 1, quizzes: 0, campaign: 0 }];
}

function refusal() {
  return Object.assign(new Error("Missing or insufficient permissions."), { code: "permission-denied" });
}

function classDoc(uid: string, course: CourseProgress | null, patch: Partial<ProgressDoc> = {}): ProgressDoc {
  return {
    uid,
    displayName: uid,
    email: `${uid}@school.org`,
    classroomId: "",
    classroomName: "",
    joinCode: "",
    ...(course ? { course: JSON.stringify(course) } : {}),
    ...patch,
  };
}

type Loaded = Awaited<ReturnType<typeof load>>;

/** The fields of each write the student made to their class document. */
function writes(m: Loaded): Partial<ProgressDoc>[] {
  return vi.mocked(m.client.saveOwnProgress).mock.calls.map((call) => call[2]);
}

async function signIn(m: Loaded, uid: string) {
  m.session.startCloud();
  await settle();
  auth.listener?.(student(uid));
  await settle();
}

/** The same browser after the page reloads: its storage stays, the page's memory starts over. */
async function reloaded(tab: ReturnType<typeof openTab>) {
  const next = openTab(Object.fromEntries(tab.localStorage.values), Object.fromEntries(tab.sessionStorage.values));
  return { tab: next, m: await load() };
}

describe("work saved before accounts", () => {
  beforeEach(() => {
    auth.listener = null;
    // vi.resetModules keeps the mocked client, so what one test made it return must not carry into the next.
    vi.resetAllMocks();
  });
  afterEach(() => {
    auth.listener?.(null);
    vi.unstubAllGlobals();
  });

  it("asks whether it is theirs, and sends nothing to the class until they answer", async () => {
    const tab = openTab(workedHere());
    const m = await load();
    await signIn(m, "uid-ben");

    expect(m.session.cloudState().status).toBe("claim");
    expect(m.session.cloudState().claim).toEqual({
      kind: "local",
      text: `Intro to Python: Unit 1, 1 task done; Emberkeep: part 4 of ${EMBER_LESSON.beats.length}`,
    });
    expect(tab.localStorage.getItem(OWNER_KEY)).toBeNull();
    // The Player can't queue anything for the class meanwhile.
    const row = { lessonId: EMBER_LESSON.id, beatId: "x", status: "in_progress" as const, latestCode: "" };
    m.session.queueCampaign("emberkeep", row);
    expect(m.session.savedCampaign("emberkeep")).toBeNull();
    expect(m.client.saveOwnProgress).not.toHaveBeenCalled();
  });

  it("doesn't ask about pages and modules that were only opened", async () => {
    const tab = openTab({ [saveKey("emberkeep")]: emberSave(0) });
    const m = await load();
    await signIn(m, "uid-ben");
    expect(m.session.cloudState().status).toBe("signed-in");
    expect(tab.localStorage.getItem(OWNER_KEY)).toBe("uid-ben");
    expect(m.client.saveOwnProgress).not.toHaveBeenCalled();
  });

  it("on Yes, sends the course and every module ahead in one write, with a record of the import", async () => {
    const tab = openTab(workedHere());
    const m = await load();
    await signIn(m, "uid-ben");
    expect(await m.session.answerClaim(true)).toBe("");
    await settle();

    expect(tab.localStorage.getItem(OWNER_KEY)).toBe("uid-ben");
    expect(tab.location.reload).not.toHaveBeenCalled();
    expect(m.session.cloudState()).toMatchObject({ status: "signed-in", claim: null });
    const sent = writes(m);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].course ?? "{}")).toEqual(courseWith("unit-1/hello/one"));
    expect(sent[0].campaign?.emberkeep).toMatchObject({ lessonId: EMBER_LESSON.id, beatId: EMBER_LESSON.beats[3] });
    expect(Object.values(sent[0].imports ?? {})).toEqual([
      expect.objectContaining({ source: "this-computer", tasksDone: 1, quizzes: 0, campaign: 1 }),
    ]);
    expect(m.session.cloudState().saved?.imports).toEqual(sent[0].imports);
  });

  it("keeps the record out of the save when the rules turn it away, so the work still gets through", async () => {
    openTab({ [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")) });
    const m = await load();
    const refused = Object.assign(new Error("no"), { code: "permission-denied" });
    vi.mocked(m.client.saveOwnProgress).mockRejectedValueOnce(refused);
    await signIn(m, "uid-ben");
    await m.session.answerClaim(true);
    await settle();
    expect(m.session.cloudState().sync).toBe("failed");
    expect(await m.session.flushCloudSaves()).toBe(true);
    const sent = writes(m);
    expect(sent).toHaveLength(2);
    expect(sent[0].imports).toBeDefined();
    expect(sent[1].imports).toBeUndefined();
    expect(sent[1].course).toBeDefined();
  });

  it("keeps the record when a refusal may only mean the document is gone, and sends it with the class", async () => {
    openTab({ [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")) });
    const m = await load();
    // The document was there at sign-in; a teacher removed it before the first save.
    vi.mocked(m.client.readOwnProgress).mockResolvedValueOnce(classDoc("uid-ben", null)).mockResolvedValue(null);
    vi.mocked(m.client.saveOwnProgress).mockRejectedValueOnce(refusal());
    await signIn(m, "uid-ben");
    await m.session.answerClaim(true);
    await settle();
    expect(await m.session.flushCloudSaves()).toBe(true);
    const calls = vi.mocked(m.client.saveOwnProgress).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][1]).toBeNull();
    expect(calls[1][1]).toEqual({ classroomId: "", classroomName: "", joinCode: "" });
    expect(calls[1][2].imports).toEqual(calls[0][2].imports);
  });

  it("drops the record once the rules turn it away a second time, so the work still gets through", async () => {
    openTab({ [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")) });
    const m = await load();
    vi.mocked(m.client.readOwnProgress).mockResolvedValue(classDoc("uid-ben", null));
    vi.mocked(m.client.saveOwnProgress).mockRejectedValueOnce(refusal()).mockRejectedValueOnce(refusal());
    await signIn(m, "uid-ben");
    await m.session.answerClaim(true);
    await settle();
    expect(await m.session.flushCloudSaves()).toBe(false);
    expect(await m.session.flushCloudSaves()).toBe(true);
    const sent = writes(m);
    expect(sent.map((fields) => fields.imports !== undefined)).toEqual([true, true, false]);
    expect(sent[2].course).toBeDefined();
  });

  it("keeps the newest records, dropping the oldest in the same write", async () => {
    openTab(workedHere());
    const m = await load();
    const imports = Object.fromEntries(Array.from({ length: MAX_IMPORTS }, (_, minute) => pastImport(minute)));
    vi.mocked(m.client.readOwnProgress).mockResolvedValue(classDoc("uid-ben", null, { imports }));
    await signIn(m, "uid-ben");
    await m.session.answerClaim(true);
    await settle();
    const [call] = vi.mocked(m.client.saveOwnProgress).mock.calls;
    expect(call[3]).toEqual([pastImport(0)[0]]);
    const [added] = Object.keys(call[2].imports ?? {});
    const kept = Object.keys(m.session.cloudState().saved?.imports ?? {});
    expect(kept).toHaveLength(MAX_IMPORTS);
    expect(kept).toContain(added);
    expect(kept).not.toContain(pastImport(0)[0]);
  });

  it("sends work that is only typed code without a record (it adds nothing the teacher counts)", async () => {
    const typed = withExercise("unit-1/hello/one", (previous) => ({ ...previous, code: "print('hi')" }));
    openTab({ [PROGRESS_KEY]: JSON.stringify(typed(emptyProgress())) });
    const m = await load();
    await signIn(m, "uid-ben");
    expect(m.session.cloudState().status).toBe("claim");
    await m.session.answerClaim(true);
    await settle();
    const sent = writes(m);
    expect(sent).toHaveLength(1);
    expect(sent[0].course).toBeDefined();
    expect(sent[0].imports).toBeUndefined();
  });

  it("goes on in a tab whose question another tab answered", async () => {
    const tab = openTab(workedHere());
    const m = await load();
    await signIn(m, "uid-ben");
    expect(m.session.cloudState().status).toBe("claim");
    // "Yes" in another tab: that tab sends the work with its record. This one only catches up.
    tab.localStorage.values.set(OWNER_KEY, "uid-ben");
    tab.storageEvent({ key: OWNER_KEY, newValue: "uid-ben" });
    await settle();
    expect(m.session.cloudState()).toMatchObject({ status: "signed-in", claim: null });
    expect(tab.location.reload).not.toHaveBeenCalled();
    expect(writes(m).every((fields) => fields.imports === undefined)).toBe(true);
  });

  it("keeps the record in this tab until the write gets through, so a reload before then still sends it", async () => {
    const tab = openTab(workedHere());
    const m = await load();
    // The connection is bad: the write after "Yes" never gets an answer, and the student reloads the page.
    vi.mocked(m.client.saveOwnProgress).mockImplementationOnce(() => new Promise(() => undefined));
    await signIn(m, "uid-ben");
    await m.session.answerClaim(true);
    await settle();
    expect(JSON.parse(tab.sessionStorage.getItem(PENDING_IMPORT_KEY) ?? "{}")).toMatchObject({
      uid: "uid-ben",
      record: { source: "this-computer", tasksDone: 1, campaign: 1 },
    });

    const after = await reloaded(tab);
    vi.mocked(after.m.client.saveOwnProgress).mockClear();
    await signIn(after.m, "uid-ben");
    const sent = writes(after.m);
    expect(sent).toHaveLength(1);
    expect(Object.values(sent[0].imports ?? {})).toEqual([
      expect.objectContaining({ source: "this-computer", tasksDone: 1, campaign: 1 }),
    ]);
    expect(after.tab.sessionStorage.getItem(PENDING_IMPORT_KEY)).toBeNull();
  });

  it("goes on in a tab whose set-aside question another tab answered No", async () => {
    const bundle = {
      id: "b1",
      savedAt: "2026-12-01T09:00:00.000Z",
      declinedBy: [],
      keys: { [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/two")) },
    };
    const tab = openTab({ [OWNER_KEY]: "uid-ben", [SET_ASIDE_KEY]: JSON.stringify([bundle]) });
    const m = await load();
    await signIn(m, "uid-ben");
    expect(m.session.cloudState()).toMatchObject({ status: "claim", claim: { kind: "set-aside", bundleId: "b1" } });
    // "No, it isn't mine" in another tab.
    const declined = JSON.stringify([{ ...bundle, declinedBy: ["uid-ben"] }]);
    tab.localStorage.values.set(SET_ASIDE_KEY, declined);
    tab.storageEvent({ key: SET_ASIDE_KEY, newValue: declined });
    await settle();
    expect(m.session.cloudState()).toMatchObject({ status: "signed-in", claim: null });
    expect(tab.location.reload).not.toHaveBeenCalled();
    expect(tab.localStorage.getItem(PROGRESS_KEY)).toBeNull();
  });

  it("on No, clears the work when there is no room to set it aside", async () => {
    const tab = openTab(workedHere());
    const m = await load();
    await signIn(m, "uid-ben");
    const setItem = tab.localStorage.setItem;
    tab.localStorage.setItem = (key, value) => {
      if (key === SET_ASIDE_KEY) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      setItem(key, value);
    };
    expect(await m.session.answerClaim(false)).toBe("");
    expect(tab.location.reload).toHaveBeenCalledTimes(1);
    expect(tab.localStorage.getItem(PROGRESS_KEY)).toBeNull();
    expect(tab.localStorage.getItem(saveKey("emberkeep"))).toBeNull();
    expect(tab.localStorage.getItem(OWNER_KEY)).toBe("uid-ben");
    expect(m.client.saveOwnProgress).not.toHaveBeenCalled();
  });

  it("on No, sets it aside for whoever it belongs to and starts this student fresh", async () => {
    const tab = openTab(workedHere());
    const m = await load();
    await signIn(m, "uid-ben");
    expect(await m.session.answerClaim(false)).toBe("");

    expect(tab.location.reload).toHaveBeenCalledTimes(1);
    expect(m.freeze.browserStorageFrozen()).toBe(true);
    expect(tab.localStorage.getItem(OWNER_KEY)).toBe("uid-ben");
    expect(tab.localStorage.getItem(PROGRESS_KEY)).toBeNull();
    const [bundle] = m.claim.readBundles(tab.localStorage);
    expect(bundle).toMatchObject({ declinedBy: ["uid-ben"] });
    expect(bundle.ownerUid).toBeUndefined();
    expect(m.client.saveOwnProgress).not.toHaveBeenCalled();

    // After the reload Ben isn't asked again, and the page says what happened.
    const after = await reloaded(tab);
    await signIn(after.m, "uid-ben");
    expect(after.m.session.cloudState()).toMatchObject({
      status: "signed-in",
      notice: after.m.session.NOT_MINE_NOTICE,
      claim: null,
    });
    expect(after.tab.location.reload).not.toHaveBeenCalled();
    expect(after.m.client.saveOwnProgress).not.toHaveBeenCalled();
  });

  it("asks about work someone set aside here; Yes adds it, and the sync after the reload records it", async () => {
    const bundle = {
      id: "b1",
      savedAt: "2026-12-01T09:00:00.000Z",
      declinedBy: [],
      keys: { [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/two")) },
    };
    const own = JSON.stringify(courseWith("unit-1/hello/one"));
    const tab = openTab({ [OWNER_KEY]: "uid-ben", [PROGRESS_KEY]: own, [SET_ASIDE_KEY]: JSON.stringify([bundle]) });
    const m = await load();
    vi.mocked(m.client.readOwnProgress).mockResolvedValue(classDoc("uid-ben", courseWith("unit-1/hello/one")));
    await signIn(m, "uid-ben");
    expect(m.session.cloudState()).toMatchObject({
      status: "claim",
      claim: { kind: "set-aside", bundleId: "b1", text: "Intro to Python: Unit 1, 1 task done" },
    });

    expect(await m.session.answerClaim(true)).toBe("");
    expect(tab.location.reload).toHaveBeenCalledTimes(1);
    expect(m.claim.readBundles(tab.localStorage)).toEqual([]);
    expect(JSON.parse(tab.localStorage.getItem(PROGRESS_KEY) ?? "{}")).toEqual(
      courseWith("unit-1/hello/one", "unit-1/hello/two"),
    );
    // What it adds over the class copy is worked out now, before another tab can send the work itself.
    expect(JSON.parse(tab.sessionStorage.getItem(PENDING_IMPORT_KEY) ?? "{}")).toMatchObject({
      uid: "uid-ben",
      record: { source: "set-aside", tasksDone: 1, quizzes: 0, campaign: 0 },
    });
    expect(m.client.saveOwnProgress).not.toHaveBeenCalled();

    const after = await reloaded(tab);
    vi.mocked(after.m.client.readOwnProgress).mockResolvedValue(classDoc("uid-ben", courseWith("unit-1/hello/one")));
    await signIn(after.m, "uid-ben");
    const sent = writes(after.m);
    expect(sent).toHaveLength(1);
    expect(Object.values(sent[0].imports ?? {})).toEqual([
      expect.objectContaining({ source: "set-aside", tasksDone: 1, campaign: 0 }),
    ]);
    expect(after.tab.sessionStorage.getItem(PENDING_IMPORT_KEY)).toBeNull();
  });

  it("on Yes to set-aside work the class already has, goes on without a reload or a record", async () => {
    const bundle = {
      id: "b1",
      savedAt: "2026-12-01T09:00:00.000Z",
      declinedBy: [],
      keys: { [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/two")) },
    };
    const own = JSON.stringify(courseWith("unit-1/hello/one", "unit-1/hello/two"));
    const tab = openTab({ [OWNER_KEY]: "uid-ben", [PROGRESS_KEY]: own, [SET_ASIDE_KEY]: JSON.stringify([bundle]) });
    const m = await load();
    const classCopy = classDoc("uid-ben", courseWith("unit-1/hello/one", "unit-1/hello/two"));
    vi.mocked(m.client.readOwnProgress).mockResolvedValue(classCopy);
    await signIn(m, "uid-ben");
    expect(m.session.cloudState().claim?.kind).toBe("set-aside");
    expect(await m.session.answerClaim(true)).toBe("");
    await settle();
    expect(m.session.cloudState().status).toBe("signed-in");
    expect(tab.location.reload).not.toHaveBeenCalled();
    expect(tab.sessionStorage.getItem(PENDING_IMPORT_KEY)).toBeNull();
    expect(m.claim.readBundles(tab.localStorage)).toEqual([]);
    expect(m.client.saveOwnProgress).not.toHaveBeenCalled();
  });

  it("waits to ask about set-aside work until an import from before the reload has gone to the class", async () => {
    const bundle = {
      id: "b1",
      savedAt: "2026-12-01T09:00:00.000Z",
      declinedBy: [],
      keys: { [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/two")) },
    };
    const [, record] = pastImport(1);
    const tab = openTab(
      {
        [OWNER_KEY]: "uid-ben",
        [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")),
        [SET_ASIDE_KEY]: JSON.stringify([bundle]),
      },
      { [PENDING_IMPORT_KEY]: JSON.stringify({ uid: "uid-ben", record }) },
    );
    const m = await load();
    await signIn(m, "uid-ben");
    expect(m.session.cloudState()).toMatchObject({ status: "signed-in", claim: null });
    expect(Object.values(writes(m)[0]?.imports ?? {})).toEqual([record]);
    expect(m.claim.readBundles(tab.localStorage)).toHaveLength(1);
    expect(tab.sessionStorage.getItem(PENDING_IMPORT_KEY)).toBeNull();
  });

  it("on No to set-aside work, remembers it and goes on", async () => {
    const bundle = {
      id: "b1",
      savedAt: "2026-12-01T09:00:00.000Z",
      declinedBy: [],
      keys: { [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/two")) },
    };
    const tab = openTab({ [OWNER_KEY]: "uid-ben", [SET_ASIDE_KEY]: JSON.stringify([bundle]) });
    const m = await load();
    await signIn(m, "uid-ben");
    expect(await m.session.answerClaim(false)).toBe("");
    await settle();
    expect(m.session.cloudState().status).toBe("signed-in");
    expect(tab.location.reload).not.toHaveBeenCalled();
    expect(m.claim.readBundles(tab.localStorage)[0].declinedBy).toEqual(["uid-ben"]);
  });

  it("sets the last student's work aside, then brings back this student's own under their newer class copy", async () => {
    const monday = withExercise("unit-1/hello/one", (previous) => ({ ...previous, code: "print('monday')" }));
    const bens = {
      id: "b-ben",
      savedAt: "2026-12-01T09:00:00.000Z",
      ownerUid: "uid-ben",
      declinedBy: [],
      keys: { [PROGRESS_KEY]: JSON.stringify(monday(courseWith("unit-1/hello/two"))) },
    };
    const tab = openTab({
      [OWNER_KEY]: "uid-ava",
      [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/three")),
      [SET_ASIDE_KEY]: JSON.stringify([bens]),
    });
    const m = await load();
    await signIn(m, "uid-ben");
    expect(tab.location.reload).toHaveBeenCalledTimes(1);
    expect(tab.localStorage.getItem(OWNER_KEY)).toBe("uid-ben");
    expect(tab.localStorage.getItem(PROGRESS_KEY)).toBeNull();
    expect(m.claim.readBundles(tab.localStorage).map((bundle) => bundle.ownerUid)).toEqual(["uid-ben", "uid-ava"]);

    // At home on Tuesday, Ben rewrote that exercise and finished it. The class copy has that.
    const tuesday = withExercise("unit-1/hello/one", (previous) => ({ ...previous, code: "print('tuesday')" }));
    const classCopy = classDoc("uid-ben", tuesday(courseWith("unit-1/hello/one")));
    const after = await reloaded(tab);
    vi.mocked(after.m.client.readOwnProgress).mockResolvedValue(classCopy);
    await signIn(after.m, "uid-ben");
    expect(after.tab.location.reload).toHaveBeenCalledTimes(1);
    const course = JSON.parse(after.tab.localStorage.getItem(PROGRESS_KEY) ?? "{}");
    expect(course.exercises["unit-1/hello/one"]).toMatchObject({ code: "print('tuesday')", done: true });
    expect(course.exercises["unit-1/hello/two"].done).toBe(true);
    expect(after.m.claim.readBundles(after.tab.localStorage).map((bundle) => bundle.ownerUid)).toEqual(["uid-ava"]);

    const last = await reloaded(after.tab);
    vi.mocked(last.m.client.readOwnProgress).mockResolvedValue(classCopy);
    await signIn(last.m, "uid-ben");
    const sent = writes(last.m);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].course ?? "{}").exercises["unit-1/hello/one"].code).toBe("print('tuesday')");
    expect(Object.values(sent[0].imports ?? {})).toEqual([
      expect.objectContaining({ source: "set-aside", tasksDone: 1, quizzes: 0, campaign: 0 }),
    ]);
  });

  it("brings back work set aside after Sign out anyway with its own code, if the class copy is unchanged", async () => {
    const v1 = withExercise("unit-1/hello/one", (previous) => ({ ...previous, done: true, code: "v1" }));
    const avasCopy = classDoc("uid-ava", v1(emptyProgress()), { courseUpdatedAt: "2026-12-01T10:00:00.000Z" });
    const classCopies = (uid: string) => (uid === "uid-ava" ? avasCopy : null);
    const tab = openTab({ [OWNER_KEY]: "uid-ava", [PROGRESS_KEY]: JSON.stringify(v1(emptyProgress())) });
    const m = await load();
    vi.mocked(m.client.readOwnProgress).mockImplementation(async (uid) => classCopies(uid));
    await signIn(m, "uid-ava");
    // The Wi-Fi drops. Ava types v2, it can't be saved to the class, and she signs out anyway.
    vi.mocked(m.client.saveOwnProgress).mockRejectedValue(new Error("offline"));
    m.progress.updateExercise("unit-1/hello/one", (previous) => ({ ...previous, code: "v2" }));
    m.progress.flushCourseProgress();
    expect(await m.session.signOut()).toMatchObject({ unsaved: true });
    expect(await m.session.signOut(true)).toEqual({ message: "", unsaved: false });
    auth.listener?.(null);
    await settle();

    // Ben signs in here: Ava's work is set aside for her. Then he signs out, which clears his own.
    const ben = await reloaded(tab);
    vi.mocked(ben.m.client.readOwnProgress).mockImplementation(async (uid) => classCopies(uid));
    vi.mocked(ben.m.client.saveOwnProgress).mockResolvedValue(undefined);
    await signIn(ben.m, "uid-ben");
    expect(ben.tab.location.reload).toHaveBeenCalledTimes(1);
    expect(ben.m.claim.readBundles(ben.tab.localStorage).map((bundle) => bundle.ownerUid)).toEqual(["uid-ava"]);
    const benAgain = await reloaded(ben.tab);
    vi.mocked(benAgain.m.client.readOwnProgress).mockImplementation(async (uid) => classCopies(uid));
    await signIn(benAgain.m, "uid-ben");
    expect(await benAgain.m.session.signOut()).toEqual({ message: "", unsaved: false });

    // Ava comes back. Nobody saved to her class copy since, so her v2 is the newest and goes to the class.
    const ava = await reloaded(benAgain.tab);
    vi.mocked(ava.m.client.readOwnProgress).mockImplementation(async (uid) => classCopies(uid));
    await signIn(ava.m, "uid-ava");
    expect(ava.tab.location.reload).toHaveBeenCalledTimes(1);
    const last = await reloaded(ava.tab);
    vi.mocked(last.m.client.readOwnProgress).mockImplementation(async (uid) => classCopies(uid));
    vi.mocked(last.m.client.saveOwnProgress).mockClear();
    await signIn(last.m, "uid-ava");
    const sent = writes(last.m);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].course ?? "{}").exercises["unit-1/hello/one"]).toMatchObject({ code: "v2", done: true });
  });

  it("keeps the signing-in student's own bundle on a computer that has a full set", async () => {
    const bundles = Array.from({ length: 8 }, (_, index) => ({
      id: `b${index}`,
      savedAt: `2026-12-01T0${index}:00:00.000Z`,
      ownerUid: index === 0 ? "uid-ben" : `uid-s${index}`,
      declinedBy: [],
      keys: { [PROGRESS_KEY]: JSON.stringify(courseWith(`unit-1/hello/${index}`)) },
    }));
    const tab = openTab({
      [OWNER_KEY]: "uid-ava",
      [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/ava")),
      [SET_ASIDE_KEY]: JSON.stringify(bundles),
    });
    const m = await load();
    await signIn(m, "uid-ben");
    const owners = m.claim.readBundles(tab.localStorage).map((bundle) => bundle.ownerUid);
    expect(owners).toHaveLength(8);
    expect(owners).toContain("uid-ben");
    expect(owners).toContain("uid-ava");
    expect(owners).not.toContain("uid-s1");
  });

  it("clears the last student's work when it can't be set aside", async () => {
    const tab = openTab(await avaWasHere());
    const m = await load();
    const setItem = tab.localStorage.setItem;
    tab.localStorage.setItem = (key, value) => {
      if (key === SET_ASIDE_KEY) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      setItem(key, value);
    };
    await signIn(m, "uid-ben");
    expect(tab.location.reload).toHaveBeenCalledTimes(1);
    expect(tab.localStorage.getItem(PROGRESS_KEY)).toBeNull();
    expect(tab.localStorage.getItem(SET_ASIDE_KEY)).toBeNull();
    expect(tab.localStorage.getItem(OWNER_KEY)).toBe("uid-ben");
  });

  it("stops without a reload when the new owner can't be saved, so nothing is set aside under the wrong name", async () => {
    const tab = openTab(await avaWasHere());
    const m = await load();
    const setItem = tab.localStorage.setItem;
    tab.localStorage.setItem = (key, value) => {
      if (key === OWNER_KEY) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      setItem(key, value);
    };
    await signIn(m, "uid-ben");
    expect(tab.location.reload).not.toHaveBeenCalled();
    expect(m.session.cloudState()).toMatchObject({ status: "signed-in", sync: "off" });
    expect(m.session.cloudState().notice).toContain("couldn't be cleared");
    // Nothing more of this page (it still shows Ava's work) is saved here, and no file can be added to Ben's.
    expect(m.freeze.browserStorageFrozen()).toBe(true);
    expect(await m.session.addProgressFile("{}", () => true)).not.toBe("");
    expect(m.claim.readBundles(tab.localStorage).map((bundle) => bundle.ownerUid)).toEqual(["uid-ava"]);
  });
});

describe("signing in on this browser again", () => {
  beforeEach(() => {
    auth.listener = null;
    // vi.resetModules keeps the mocked client, so what one test made it return must not carry into the next.
    vi.resetAllMocks();
  });
  afterEach(() => {
    auth.listener?.(null);
    vi.unstubAllGlobals();
  });

  it("sends what the class is missing in one write, records nothing, and knows it before the Player looks", async () => {
    openTab({
      [OWNER_KEY]: "uid-ben",
      [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one", "unit-1/hello/two")),
      [saveKey("emberkeep")]: emberSave(3),
    });
    const m = await load();
    vi.mocked(m.client.readOwnProgress).mockResolvedValue(classDoc("uid-ben", courseWith("unit-1/hello/one")));
    // The write is still on its way when the Player opens.
    vi.mocked(m.client.saveOwnProgress).mockImplementationOnce(() => new Promise(() => undefined));
    await signIn(m, "uid-ben");

    expect(m.session.cloudState().status).toBe("signed-in");
    expect(m.session.savedCampaign("emberkeep")).toMatchObject({ beatId: EMBER_LESSON.beats[3] });
    const sent = writes(m);
    expect(sent).toHaveLength(1);
    expect(sent[0].course).toBeDefined();
    expect(Object.keys(sent[0].campaign ?? {})).toEqual(["emberkeep"]);
    expect(sent[0].imports).toBeUndefined();
  });

  it("sends an import's record even when another tab already sent the work", async () => {
    const [id, record] = pastImport(1);
    const tab = openTab(
      { [OWNER_KEY]: "uid-ben", [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")) },
      { [PENDING_IMPORT_KEY]: JSON.stringify({ uid: "uid-ben", record }) },
    );
    const m = await load();
    vi.mocked(m.client.readOwnProgress).mockResolvedValue(classDoc("uid-ben", courseWith("unit-1/hello/one")));
    await signIn(m, "uid-ben");
    expect(writes(m)).toEqual([{ imports: { [id]: record } }]);
    expect(tab.sessionStorage.getItem(PENDING_IMPORT_KEY)).toBeNull();
  });

  it("forgets an import's record the class already has", async () => {
    const [id, record] = pastImport(1);
    const tab = openTab(
      { [OWNER_KEY]: "uid-ben", [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")) },
      { [PENDING_IMPORT_KEY]: JSON.stringify({ uid: "uid-ben", record }) },
    );
    const m = await load();
    const classCopy = classDoc("uid-ben", courseWith("unit-1/hello/one"), { imports: { [id]: record } });
    vi.mocked(m.client.readOwnProgress).mockResolvedValue(classCopy);
    await signIn(m, "uid-ben");
    expect(m.client.saveOwnProgress).not.toHaveBeenCalled();
    expect(tab.sessionStorage.getItem(PENDING_IMPORT_KEY)).toBeNull();
  });

  it("says to reload when part of the site doesn't download, instead of waiting forever", async () => {
    openTab({ [OWNER_KEY]: "uid-ben" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.resetModules();
    vi.doMock("./claim", () => {
      throw new Error("Loading chunk failed.");
    });
    try {
      const session = await import("./session");
      session.provideOutlines([], UNITS);
      session.startCloud();
      await settle();
      auth.listener?.(student("uid-ben"));
      await settle();
      expect(session.cloudState()).toMatchObject({ status: "signed-in", sync: "off" });
      expect(session.cloudState().notice).toContain("Reload the page");
      expect(await session.addProgressFile("{}", () => true)).not.toBe("");
    } finally {
      vi.doUnmock("./claim");
      vi.mocked(console.error).mockRestore();
    }
  });

  it("sends nothing when the class already has it all", async () => {
    openTab({ [OWNER_KEY]: "uid-ben", ...workedHere() });
    const m = await load();
    const row = {
      lessonId: EMBER_LESSON.id,
      beatId: EMBER_LESSON.beats[3],
      status: "in_progress" as const,
      latestCode: "",
      updatedAt: "x",
    };
    vi.mocked(m.client.readOwnProgress).mockResolvedValue(
      classDoc("uid-ben", courseWith("unit-1/hello/one"), { campaign: { emberkeep: row } }),
    );
    await signIn(m, "uid-ben");
    expect(m.session.cloudState().status).toBe("signed-in");
    expect(m.client.saveOwnProgress).not.toHaveBeenCalled();
  });
});

describe("joining a class", () => {
  beforeEach(() => {
    auth.listener = null;
    vi.resetAllMocks();
  });
  afterEach(() => {
    vi.useRealTimers();
    auth.listener?.(null);
    vi.unstubAllGlobals();
  });

  it("doesn't let a save that was reading the class copy put the class back to none", async () => {
    // A new student (no class document yet) with no work: nothing is written at sign-in.
    openTab({ [OWNER_KEY]: "uid-ben" });
    const m = await load();
    const order: string[] = [];
    let readDone: (value: null) => void = () => undefined;
    // The first read is the sign-in's. The second is the save's, checking whether another tab made the document.
    vi.mocked(m.client.readOwnProgress)
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(() => new Promise((resolve) => (readDone = resolve)));
    vi.mocked(m.client.saveOwnProgress).mockImplementation(async (_identity, placement) => {
      order.push(`save, class ${placement ? `"${placement.classroomId}"` : "left out"}`);
    });
    let joinDone: () => void = () => undefined;
    vi.mocked(m.client.joinClassroom).mockImplementation(async () => {
      order.push('join, class "room-1"');
      await new Promise<void>((resolve) => (joinDone = resolve));
      return { placement: { classroomId: "room-1", classroomName: "Room 1", joinCode: "ABCD" }, wrote: true };
    });
    await signIn(m, "uid-ben");
    expect(m.session.cloudState().status).toBe("signed-in");

    // A task done: the timed save starts and reads the class copy.
    vi.useFakeTimers();
    m.progress.updateExercise("unit-1/hello/one", (previous) => ({ ...previous, done: true }));
    await vi.advanceTimersByTimeAsync(6000);
    vi.useRealTimers();
    expect(m.client.readOwnProgress).toHaveBeenCalledTimes(2);

    // Meanwhile the student joins a class. The read finds no document, before the join's write is answered.
    const joined = m.session.joinWithCode("ABCD");
    await settle();
    readDone(null);
    await settle();
    joinDone();
    expect(await joined).toBe("");
    await settle();
    expect(order).toEqual(['join, class "room-1"', "save, class left out"]);
    expect(m.session.cloudState().placement.classroomId).toBe("room-1");
  });
});

describe("signing out", () => {
  beforeEach(() => {
    auth.listener = null;
    // vi.resetModules keeps the mocked client, so what one test made it return must not carry into the next.
    vi.resetAllMocks();
  });
  afterEach(() => {
    auth.listener?.(null);
    vi.unstubAllGlobals();
  });

  it("clears this browser once the class has everything, so the next student starts fresh", async () => {
    const tab = openTab({ [OWNER_KEY]: "uid-ben", [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")) });
    const m = await load();
    vi.mocked(m.client.readOwnProgress).mockResolvedValue(classDoc("uid-ben", courseWith("unit-1/hello/one")));
    await signIn(m, "uid-ben");

    expect(await m.session.signOut()).toEqual({ message: "", unsaved: false });
    expect(m.client.signOutOfClass).toHaveBeenCalledTimes(1);
    expect(tab.location.reload).toHaveBeenCalledTimes(1);
    expect(tab.localStorage.getItem(PROGRESS_KEY)).toBeNull();
    expect(tab.localStorage.getItem(OWNER_KEY)).toBeNull();
    expect(tab.sessionStorage.getItem(m.session.NOTICE_KEY)).toBe(m.session.SIGNED_OUT_NOTICE);

    const after = await reloaded(tab);
    after.m.session.startCloud();
    await settle();
    auth.listener?.(null);
    await settle();
    expect(after.m.session.cloudState()).toMatchObject({
      status: "signed-out",
      notice: after.m.session.SIGNED_OUT_NOTICE,
    });
  });

  it("first sends what the student's other tabs saved in this browser, since their queues stop", async () => {
    const tab = openTab({ [OWNER_KEY]: "uid-ben", [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")) });
    const m = await load();
    vi.mocked(m.client.readOwnProgress).mockResolvedValue(classDoc("uid-ben", courseWith("unit-1/hello/one")));
    await signIn(m, "uid-ben");
    expect(m.client.saveOwnProgress).not.toHaveBeenCalled();

    // Another tab finished a task and moved Emberkeep on. Both are saved in this browser; that tab hasn't sent them.
    const newer = JSON.stringify(courseWith("unit-1/hello/one", "unit-1/hello/two"));
    tab.localStorage.setItem(PROGRESS_KEY, newer);
    tab.storageEvent({ key: PROGRESS_KEY, newValue: newer });
    tab.localStorage.setItem(saveKey("emberkeep"), emberSave(LAST_PART));

    expect(await m.session.signOut()).toEqual({ message: "", unsaved: false });
    const sent = writes(m);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].course ?? "{}")).toEqual(courseWith("unit-1/hello/one", "unit-1/hello/two"));
    expect(sent[0].campaign?.emberkeep).toMatchObject({ beatId: EMBER_LESSON.beats[LAST_PART] });
    expect(tab.localStorage.getItem(PROGRESS_KEY)).toBeNull();
  });

  it("doesn't clear another tab's work when it can't be sent", async () => {
    const tab = openTab({ [OWNER_KEY]: "uid-ben", [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")) });
    const m = await load();
    vi.mocked(m.client.readOwnProgress).mockResolvedValue(classDoc("uid-ben", courseWith("unit-1/hello/one")));
    vi.mocked(m.client.saveOwnProgress).mockRejectedValue(new Error("offline"));
    await signIn(m, "uid-ben");
    const newer = JSON.stringify(courseWith("unit-1/hello/one", "unit-1/hello/two"));
    tab.localStorage.setItem(PROGRESS_KEY, newer);
    tab.storageEvent({ key: PROGRESS_KEY, newValue: newer });

    expect(await m.session.signOut()).toMatchObject({ unsaved: true });
    expect(m.client.signOutOfClass).not.toHaveBeenCalled();
    expect(tab.localStorage.getItem(PROGRESS_KEY)).toBe(newer);
  });

  it("sends code typed at the class's place that never got through, before this browser is cleared", async () => {
    const part = 3;
    const row = {
      lessonId: EMBER_LESSON.id,
      beatId: EMBER_LESSON.beats[part],
      status: "in_progress" as const,
      latestCode: "print('old')",
      updatedAt: "2026-12-01T10:00:00.000Z",
    };
    const classCopy = classDoc("uid-ben", courseWith("unit-1/hello/one"), { campaign: { emberkeep: row } });
    // Ben typed new code at the same part yesterday. Its save didn't get through, and he signed out anyway.
    const tab = openTab({
      [OWNER_KEY]: "uid-ben",
      [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")),
      [saveKey("emberkeep")]: emberSaveWithCode(part, "print('new work')", "2026-12-02T10:05:00.000Z"),
    });
    const m = await load();
    vi.mocked(m.client.readOwnProgress).mockResolvedValue(classCopy);
    await signIn(m, "uid-ben");
    expect(writes(m).map((fields) => fields.campaign?.emberkeep?.latestCode)).toEqual(["print('new work')"]);

    expect(await m.session.signOut()).toEqual({ message: "", unsaved: false });
    expect(tab.localStorage.getItem(saveKey("emberkeep"))).toBeNull();
  });

  it("sends code another tab saved at the class's place, before this browser is cleared", async () => {
    const part = 3;
    const row = {
      lessonId: EMBER_LESSON.id,
      beatId: EMBER_LESSON.beats[part],
      status: "in_progress" as const,
      latestCode: "print('old')",
      updatedAt: "2026-12-01T10:00:00.000Z",
    };
    const tab = openTab({ [OWNER_KEY]: "uid-ben", [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")) });
    const m = await load();
    vi.mocked(m.client.readOwnProgress).mockResolvedValue(
      classDoc("uid-ben", courseWith("unit-1/hello/one"), { campaign: { emberkeep: row } }),
    );
    await signIn(m, "uid-ben");
    // Another tab's Player saved new code at that part here; its own save to the class is still waiting there.
    const now = new Date().toISOString();
    tab.localStorage.setItem(saveKey("emberkeep"), emberSaveWithCode(part, "print('tab two')", now));
    expect(await m.session.signOut()).toEqual({ message: "", unsaved: false });
    expect(writes(m).map((fields) => fields.campaign?.emberkeep?.latestCode)).toEqual(["print('tab two')"]);
    expect(tab.localStorage.getItem(saveKey("emberkeep"))).toBeNull();
  });

  it("keeps the work on this computer when the student signs out anyway with saves not through", async () => {
    const tab = openTab({ [OWNER_KEY]: "uid-ben", [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")) });
    const m = await load();
    vi.mocked(m.client.saveOwnProgress).mockRejectedValue(new Error("offline"));
    await signIn(m, "uid-ben");

    expect(await m.session.signOut()).toMatchObject({ unsaved: true });
    expect(m.client.signOutOfClass).not.toHaveBeenCalled();
    expect(await m.session.signOut(true)).toEqual({ message: "", unsaved: false });
    expect(m.client.signOutOfClass).toHaveBeenCalledTimes(1);
    expect(tab.location.reload).not.toHaveBeenCalled();
    expect(tab.localStorage.getItem(PROGRESS_KEY)).not.toBeNull();
    expect(tab.localStorage.getItem(OWNER_KEY)).toBe("uid-ben");
    // A note goes with the work: it holds saves the class doesn't have, built on the class copy read at sign-in.
    expect(JSON.parse(tab.localStorage.getItem(UNSENT_KEY) ?? "{}")).toEqual({ uid: "uid-ben", classCopies: [""] });
  });
});

describe("adding a progress file", () => {
  beforeEach(() => {
    auth.listener = null;
    // vi.resetModules keeps the mocked client, so what one test made it return must not carry into the next.
    vi.resetAllMocks();
  });
  afterEach(() => {
    auth.listener?.(null);
    vi.unstubAllGlobals();
  });

  function fileFrom(name: string, email: string, course: CourseProgress): string {
    const values = new Map([[PROGRESS_KEY, JSON.stringify(course)]]);
    const store = {
      get length() {
        return values.size;
      },
      key: (index: number) => [...values.keys()][index] ?? null,
      getItem: (key: string) => values.get(key) ?? null,
    };
    return exportProgress(store, { name, email });
  }

  async function signedInBen() {
    const tab = openTab({ [OWNER_KEY]: "uid-ben", [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")) });
    const m = await load();
    vi.mocked(m.client.readOwnProgress).mockResolvedValue(classDoc("uid-ben", courseWith("unit-1/hello/one")));
    await signIn(m, "uid-ben");
    return { tab, m };
  }

  it("asks first when the file is someone else's, adds it to this browser, and reloads to send it", async () => {
    const { tab, m } = await signedInBen();
    const confirm = vi.fn(() => true);
    const text = fileFrom("Ava R", "ava@school.org", courseWith("unit-1/hello/two"));
    expect(await m.session.addProgressFile(text, confirm)).toBe("");
    expect(confirm).toHaveBeenCalledWith("This file is from Ava R. Add it to your account anyway?");
    expect(tab.location.reload).toHaveBeenCalledTimes(1);
    expect(JSON.parse(tab.localStorage.getItem(PROGRESS_KEY) ?? "{}")).toEqual(
      courseWith("unit-1/hello/one", "unit-1/hello/two"),
    );
    expect(JSON.parse(tab.sessionStorage.getItem(PENDING_IMPORT_KEY) ?? "{}")).toMatchObject({
      uid: "uid-ben",
      record: { source: "file", fileOwner: "ava@school.org", tasksDone: 1 },
    });

    const after = await reloaded(tab);
    vi.mocked(after.m.client.readOwnProgress).mockResolvedValue(classDoc("uid-ben", courseWith("unit-1/hello/one")));
    await signIn(after.m, "uid-ben");
    expect(Object.values(writes(after.m)[0]?.imports ?? {})).toEqual([
      expect.objectContaining({ source: "file", fileOwner: "ava@school.org", tasksDone: 1 }),
    ]);
  });

  it("counts only what the file brought, not the student's own work still on its way to the class", async () => {
    const { tab, m } = await signedInBen();
    // Ben finished task two himself. It waits in the queue (it goes out within 40 seconds).
    m.progress.updateExercise("unit-1/hello/two", (previous) => ({ ...previous, done: true }));
    expect(m.client.saveOwnProgress).not.toHaveBeenCalled();
    const text = fileFrom("Ben", "uid-ben@school.org", courseWith("unit-1/hello/three"));
    expect(await m.session.addProgressFile(text, () => true)).toBe("");
    expect(JSON.parse(tab.sessionStorage.getItem(PENDING_IMPORT_KEY) ?? "{}").record).toMatchObject({
      source: "file",
      tasksDone: 1,
    });
  });

  it("changes nothing when the student says no, or the file isn't one", async () => {
    const { tab, m } = await signedInBen();
    const before = tab.localStorage.getItem(PROGRESS_KEY);
    const text = fileFrom("Ava R", "ava@school.org", courseWith("unit-1/hello/two"));
    expect(await m.session.addProgressFile(text, () => false)).toBe("");
    expect(await m.session.addProgressFile("not json", () => true)).toBe("That file isn't an Emberkeep progress file.");
    expect(tab.localStorage.getItem(PROGRESS_KEY)).toBe(before);
    expect(tab.location.reload).not.toHaveBeenCalled();
  });

  it("doesn't ask about the student's own file, and says so when it has nothing new", async () => {
    const { tab, m } = await signedInBen();
    const confirm = vi.fn(() => true);
    const text = fileFrom("Ben", "uid-ben@school.org", courseWith("unit-1/hello/one"));
    expect(await m.session.addProgressFile(text, confirm)).toBe("That file has nothing that isn't already here.");
    expect(confirm).not.toHaveBeenCalled();
    expect(tab.location.reload).not.toHaveBeenCalled();
  });
});

describe("teacher marks", () => {
  beforeEach(() => {
    auth.listener = null;
    vi.resetAllMocks();
    marksFeed.watches.length = 0;
  });
  afterEach(() => {
    auth.listener?.(null);
    vi.unstubAllGlobals();
  });

  const mark = { at: "2026-12-02T10:41:00.000Z", by: "carter.weska@school.org", byName: "Mr. Weska" };
  const teacherDoc: AdjustmentsDoc = {
    uid: "uid-ben",
    course: { "unit-1": mark, "unit-1/hello/two": mark, "not a path!": mark },
    campaign: { "emberkeep/first-words": mark },
    updatedAt: mark.at,
    updatedBy: mark.by,
  };

  /** Ben's own browser, level with his class copy: nothing needs saving. */
  async function bensBrowser() {
    const tab = openTab({ [OWNER_KEY]: "uid-ben", [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")) });
    const m = await load();
    vi.mocked(m.client.readOwnProgress).mockResolvedValue(classDoc("uid-ben", courseWith("unit-1/hello/one")));
    return { tab, m };
  }

  it("shows the teacher's marks once the sync runs, and saves nothing because of them", async () => {
    const { tab, m } = await bensBrowser();
    await signIn(m, "uid-ben");
    expect(m.session.cloudState().status).toBe("signed-in");
    expect(marksFeed.watches.map((watch) => watch.uid)).toEqual(["uid-ben"]);
    const before = tab.localStorage.writes.length;

    marksFeed.watches[0].onDoc(teacherDoc);
    expect(m.marks.getCourseMarks()).toEqual({ "unit-1": mark, "unit-1/hello/two": mark });
    expect(m.session.cloudState().marks.campaign).toEqual({ "emberkeep/first-words": mark });

    // Only shown: the tab closing sends nothing to the class, and nothing goes into this browser's progress.
    m.progress.flushCourseProgress();
    expect(await m.session.flushCloudSaves()).toBe(true);
    await settle();
    expect(m.client.saveOwnProgress).not.toHaveBeenCalled();
    expect(tab.localStorage.writes.slice(before)).toEqual([]);
    expect(m.progress.getCourseProgress()).toEqual(courseWith("unit-1/hello/one"));

    // The teacher's Undo: the next document has no marks, and none are shown.
    marksFeed.watches[0].onDoc(null);
    expect(m.marks.getCourseMarks()).toBe(m.marks.NO_MARKS);
    expect(m.session.cloudState().marks.campaign).toEqual({});
  });

  it("shows none while the student hasn't said whose saved work this is, and starts once they answer", async () => {
    openTab(workedHere());
    const m = await load();
    await signIn(m, "uid-ben");
    expect(m.session.cloudState().status).toBe("claim");
    expect(m.client.watchAdjustments).not.toHaveBeenCalled();

    await m.session.answerClaim(true);
    await settle();
    expect(m.session.cloudState().status).toBe("signed-in");
    expect(marksFeed.watches.map((watch) => watch.uid)).toEqual(["uid-ben"]);
  });

  it("stops and forgets the marks when the student signs out", async () => {
    const { m } = await bensBrowser();
    await signIn(m, "uid-ben");
    marksFeed.watches[0].onDoc(teacherDoc);
    expect(m.marks.getCourseMarks()).not.toBe(m.marks.NO_MARKS);

    auth.listener?.(null);
    await settle();
    expect(marksFeed.watches[0].stopped).toBe(true);
    expect(m.marks.getCourseMarks()).toBe(m.marks.NO_MARKS);
    expect(m.session.cloudState().marks.campaign).toEqual({});
    // A late document from the old watch changes nothing.
    marksFeed.watches[0].onDoc(teacherDoc);
    expect(m.marks.getCourseMarks()).toBe(m.marks.NO_MARKS);
  });

  it("stops the last student's marks when someone else signs in", async () => {
    const { m } = await bensBrowser();
    await signIn(m, "uid-ben");
    marksFeed.watches[0].onDoc(teacherDoc);
    auth.listener?.(student("uid-ava"));
    await settle();
    expect(marksFeed.watches[0].stopped).toBe(true);
    expect(m.marks.getCourseMarks()).toBe(m.marks.NO_MARKS);
  });

  it("gives a teacher who isn't a student no marks", async () => {
    openTab({});
    const m = await load();
    m.session.startCloud();
    await settle();
    auth.listener?.({ uid: "t", email: "carter.weska@gmail.com", displayName: "Carter", student: false, teacher: true });
    await settle();
    expect(m.session.cloudState().status).toBe("signed-in");
    expect(m.client.watchAdjustments).not.toHaveBeenCalled();
  });

  it("shows no marks when they can't be read (rules without marks yet)", async () => {
    const { m } = await bensBrowser();
    await signIn(m, "uid-ben");
    marksFeed.watches[0].onDoc(teacherDoc);
    marksFeed.watches[0].onError(refusal());
    expect(m.marks.getCourseMarks()).toBe(m.marks.NO_MARKS);
    expect(m.session.cloudState().marks.campaign).toEqual({});
    expect(m.session.cloudState().notice).toBe("");
  });
});
