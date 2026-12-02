import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Identity } from "./client";

/** The sign-in listener session.ts hands to watchSignIn, so a test can sign a student in. */
const auth = vi.hoisted(() => ({ listener: null as ((identity: Identity | null) => void) | null }));

vi.mock("./config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./config")>()),
  cloudEnabled: true,
}));

vi.mock("./client", () => ({
  courseFields: vi.fn(() => ({})),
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

/** A page of the site in one tab: its storage (shared with the site's other tabs), events, and reload. */
function openTab(initial: Record<string, string>) {
  const storage = memoryStorage(initial);
  const listeners = new Map<string, Set<(event: StorageEventLike) => void>>();
  const page = {
    localStorage: storage,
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

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Fresh copies of the session and everything it shares state with, so no test leaks into the next. */
async function load() {
  vi.resetModules();
  const session = await import("./session");
  const owner = await import("./owner");
  const progress = await import("../course/progress");
  const freeze = await import("../browser-freeze");
  const client = await import("./client");
  return { session, owner, progress, freeze, client };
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
    expect([...tab.localStorage.values.keys()]).toEqual([m.owner.OWNER_KEY]);
    expect(tab.localStorage.getItem(m.owner.OWNER_KEY)).toBe("uid-ben");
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
