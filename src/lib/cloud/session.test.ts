import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CourseProgress } from "../course/contracts";
import { PROGRESS_KEY, emptyProgress, withExercise } from "../course/progress";
import { campaignOutline } from "../lesson/modules";
import { saveKey } from "../lesson/save-format";
import { SET_ASIDE_KEY } from "./claim";
import type { Identity, ProgressDoc } from "./client";
import { PENDING_IMPORT_KEY } from "./imports";
import { OWNER_KEY } from "./owner";
import { exportProgress } from "./transfer";

/** The sign-in listener session.ts hands to watchSignIn, so a test can sign a student in. */
const auth = vi.hoisted(() => ({ listener: null as ((identity: Identity | null) => void) | null }));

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
  const freeze = await import("../browser-freeze");
  const client = await import("./client");
  // Loaded here first, so the sign-in's own dynamic import of it is quick.
  const claim = await import("./claim");
  const { campaignOutline } = await import("../lesson/modules");
  const outline = campaignOutline();
  session.provideOutlines(outline, UNITS);
  return { session, owner, progress, freeze, client, claim, outline };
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

/** One task done in Intro to Python, and Emberkeep at part 4: work, saved in this browser. */
function workedHere(): Record<string, string> {
  return { [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")), [saveKey("emberkeep")]: emberSave(3) };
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
    expect(JSON.parse(tab.sessionStorage.getItem(PENDING_IMPORT_KEY) ?? "{}")).toEqual({
      uid: "uid-ben",
      source: "set-aside",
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

  it("brings back a student's own set-aside work in the same reload that sets the last student's aside", async () => {
    const bens = { id: "b-ben", savedAt: "2026-12-01T09:00:00.000Z", ownerUid: "uid-ben", declinedBy: [], keys: {
      [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/two")),
    } };
    const tab = openTab({
      [OWNER_KEY]: "uid-ava",
      [PROGRESS_KEY]: JSON.stringify(courseWith("unit-1/hello/one")),
      [SET_ASIDE_KEY]: JSON.stringify([bens]),
    });
    const m = await load();
    await signIn(m, "uid-ben");
    expect(tab.location.reload).toHaveBeenCalledTimes(1);
    expect(tab.localStorage.getItem(OWNER_KEY)).toBe("uid-ben");
    expect(JSON.parse(tab.localStorage.getItem(PROGRESS_KEY) ?? "{}")).toEqual(courseWith("unit-1/hello/two"));
    expect(m.claim.readBundles(tab.localStorage).map((bundle) => bundle.ownerUid)).toEqual(["uid-ava"]);
    expect(tab.sessionStorage.getItem(PENDING_IMPORT_KEY)).toContain("set-aside");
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
    expect(JSON.parse(tab.sessionStorage.getItem(PENDING_IMPORT_KEY) ?? "{}")).toEqual({
      uid: "uid-ben",
      source: "file",
      fileOwner: "ava@school.org",
    });

    const after = await reloaded(tab);
    vi.mocked(after.m.client.readOwnProgress).mockResolvedValue(classDoc("uid-ben", courseWith("unit-1/hello/one")));
    await signIn(after.m, "uid-ben");
    expect(Object.values(writes(after.m)[0]?.imports ?? {})).toEqual([
      expect.objectContaining({ source: "file", fileOwner: "ava@school.org", tasksDone: 1 }),
    ]);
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
