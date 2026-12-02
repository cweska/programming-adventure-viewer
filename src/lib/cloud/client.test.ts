import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MARK_BATCH_SIZE,
  fromStoredKey,
  listAdjustments,
  onSchoolDomain,
  removeMark,
  saveOwnProgress,
  setMarks,
  signInMessage,
  toStoredKey,
  watchAdjustments,
  type AdjustmentsDoc,
  type Identity,
} from "./client";
import { SCHOOL_DOMAIN } from "./config";

/** The Firestore calls a save makes. `deleteField()` stands in as a marker the test can find. */
const store = vi.hoisted(() => ({
  setDoc: vi.fn(async (..._args: unknown[]) => undefined),
  /** The listener and error handler of the last onSnapshot, so a test can send it a document. */
  snapshot: null as null | { path: string; next: (snap: unknown) => void; error: (error: unknown) => void },
  unsubscribe: vi.fn(),
  /** Every batch made: what it set, and whether it was committed. `failAt` makes that batch's commit fail. */
  batches: [] as { sets: [string, unknown, unknown][]; committed: boolean }[],
  failAt: -1,
  /** What getDocs gives back for a collection. */
  docs: [] as { id: string; data: () => unknown }[],
}));
const DELETE = "(delete this field)";

vi.mock("./config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./config")>()),
  cloudConfig: { apiKey: "k", authDomain: "a", projectId: "p", appId: "i" },
}));
vi.mock("firebase/app", () => ({ getApps: () => [], initializeApp: () => ({}) }));
vi.mock("firebase/auth", () => ({
  getAuth: () => ({}),
  setPersistence: async () => undefined,
  browserLocalPersistence: {},
}));
vi.mock("firebase/firestore", () => ({
  getFirestore: () => ({}),
  doc: (_db: unknown, ...path: string[]) => path.join("/"),
  setDoc: store.setDoc,
  deleteField: () => DELETE,
  collection: (_db: unknown, path: string) => path,
  getDocs: async (path: string) => ({ docs: path === "adjustments" ? store.docs : [] }),
  writeBatch: () => {
    const batch = { sets: [] as [string, unknown, unknown][], committed: false };
    const index = store.batches.push(batch) - 1;
    return {
      set: (path: string, fields: unknown, options: unknown) => batch.sets.push([path, fields, options]),
      commit: async () => {
        if (index === store.failAt) throw Object.assign(new Error("denied"), { code: "permission-denied" });
        batch.committed = true;
      },
    };
  },
  onSnapshot: (path: string, next: (snap: unknown) => void, error: (error: unknown) => void) => {
    store.snapshot = { path, next, error };
    return store.unsubscribe;
  },
}));

describe("onSchoolDomain", () => {
  it("accepts only addresses that end in the school domain", () => {
    expect(onSchoolDomain(`Ava.R@${SCHOOL_DOMAIN.toUpperCase()}`, SCHOOL_DOMAIN)).toBe(true);
    expect(onSchoolDomain("ava@gmail.com", SCHOOL_DOMAIN)).toBe(false);
    expect(onSchoolDomain(`ava@not${SCHOOL_DOMAIN}`, SCHOOL_DOMAIN)).toBe(false);
    expect(onSchoolDomain("zed@students.invalid", SCHOOL_DOMAIN)).toBe(false);
    expect(onSchoolDomain("ava@school.org", "")).toBe(false);
  });
});

describe("signInMessage", () => {
  const message = (code: string) => signInMessage({ code });

  it("tells the student what to do for Google sign-in problems", () => {
    expect(message("auth/admin-restricted-operation")).toBe("This site isn't set up for sign-in yet. Tell your teacher.");
    expect(message("auth/operation-not-allowed")).toBe("This site isn't set up for sign-in yet. Tell your teacher.");
    expect(message("auth/user-disabled")).toBe("This account is turned off. Tell your teacher.");
    expect(message("auth/popup-blocked")).toContain("Allow pop-ups");
    expect(message("auth/network-request-failed")).toContain("No internet connection");
  });

  it("never talks about usernames or passwords", () => {
    for (const code of ["auth/invalid-credential", "auth/wrong-password", "auth/user-not-found", "auth/invalid-email"]) {
      expect(message(code)).toBe("Sign-in didn't work. Try again, or tell your teacher.");
    }
    expect(signInMessage(new Error("boom"))).toBe("Sign-in didn't work. Try again, or tell your teacher.");
  });
});

describe("saveOwnProgress", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    store.setDoc.mockClear();
  });

  const ben: Identity = { uid: "uid-ben", email: "ben@school.org", displayName: "Ben", student: true, teacher: false };
  const record = { at: "2026-12-02T10:41:00.000Z", source: "file" as const, tasksDone: 1, quizzes: 0, campaign: 0 };

  it("adds an import record and removes old ones in the same write", async () => {
    vi.stubGlobal("window", {});
    await saveOwnProgress(ben, null, { imports: { "20261202104100000": record } }, ["1", "2"]);
    const [[path, fields, options]] = store.setDoc.mock.calls;
    expect(path).toBe("progress/uid-ben");
    expect(options).toEqual({ merge: true });
    expect((fields as Record<string, unknown>).imports).toEqual({ "20261202104100000": record, 1: DELETE, 2: DELETE });
    // Without a class to send, the document keeps the class it has.
    expect(fields).not.toHaveProperty("classroomId");
  });

  it("leaves the records alone when none are dropped", async () => {
    vi.stubGlobal("window", {});
    await saveOwnProgress(ben, { classroomId: "c", classroomName: "C", joinCode: "EMBER" }, { course: "{}" });
    const [[, fields]] = store.setDoc.mock.calls;
    expect(fields).not.toHaveProperty("imports");
    expect(fields).toMatchObject({ classroomId: "c", course: "{}" });
  });
});

describe("teacher marks", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    store.snapshot = null;
  });

  const mark = { at: "2026-12-02T10:41:00.000Z", by: "carter.weska@school.org" };

  it("stores a mark's key as it is, '/' and all (the rules tests show Firestore takes it)", () => {
    const keys = ["hello-world", "hello-world/first-words", "hello-world/first-words/say-hello", "emberkeep/lesson"];
    for (const key of keys) {
      expect(toStoredKey(key)).toBe(key);
      expect(fromStoredKey(toStoredKey(key))).toBe(key);
    }
  });

  it("listens to the student's own marks, and hears none while there is no document", async () => {
    vi.stubGlobal("window", {});
    const heard: (AdjustmentsDoc | null)[] = [];
    const errors: unknown[] = [];
    const stop = await watchAdjustments("uid-ben", (doc) => heard.push(doc), (error) => errors.push(error));
    expect(store.snapshot?.path).toBe("adjustments/uid-ben");
    store.snapshot?.next({ exists: () => false, data: () => undefined });
    const data = { uid: "uid-ben", course: { "hello-world/first-words": mark }, updatedAt: mark.at, updatedBy: mark.by };
    store.snapshot?.next({ exists: () => true, data: () => data });
    expect(heard[0]).toBeNull();
    expect(heard[1]?.course).toEqual({ "hello-world/first-words": mark });
    expect(heard[1]?.campaign).toBeUndefined();
    store.snapshot?.error({ code: "permission-denied" });
    expect(errors).toEqual([{ code: "permission-denied" }]);
    stop();
    expect(store.unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe("a teacher's marks", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    store.setDoc.mockClear();
    store.batches = [];
    store.failAt = -1;
    store.docs = [];
  });

  const teacher = { email: "Carter.Weska@School.org", displayName: "Mr. Weska" };
  const at = "2026-12-02T15:00:00.000Z";
  const mark = { at, by: "carter.weska@school.org", byName: "Mr. Weska" };

  it("writes each student's marks in one merge, MARK_BATCH_SIZE students to a batch", async () => {
    vi.stubGlobal("window", {});
    const entries = Array.from({ length: 45 }, (_, index) => ({
      uid: `s${index}`,
      area: "course" as const,
      key: "hello-world/first-words",
    }));
    entries.push({ uid: "s0", area: "course", key: "hello-world/first-words/say-hello" });
    const heard: [number, number][] = [];
    const written = await setMarks(entries, teacher, { at, onBatch: (done, total) => heard.push([done, total]) });
    expect(written).toEqual(mark);
    expect(MARK_BATCH_SIZE).toBe(20);
    expect(store.batches.map((batch) => batch.sets.length)).toEqual([20, 20, 5]);
    expect(store.batches.every((batch) => batch.committed)).toBe(true);
    expect(heard).toEqual([
      [20, 45],
      [40, 45],
      [45, 45],
    ]);
    const [path, fields, options] = store.batches[0].sets[0];
    expect(path).toBe("adjustments/s0");
    expect(options).toEqual({ merge: true });
    // Only the rules' fields: who it is for, the marks, and which teacher changed it (lower case) when.
    expect(fields).toEqual({
      uid: "s0",
      course: { "hello-world/first-words": mark, "hello-world/first-words/say-hello": mark },
      updatedAt: at,
      updatedBy: "carter.weska@school.org",
    });
    expect(store.setDoc).not.toHaveBeenCalled();
  });

  it("puts campaign marks in their own map, and stops at a batch that fails", async () => {
    vi.stubGlobal("window", {});
    store.failAt = 1;
    const entries = Array.from({ length: 30 }, (_, index) => ({
      uid: `s${index}`,
      area: "campaign" as const,
      key: "emberkeep",
    }));
    const heard: number[] = [];
    await expect(setMarks(entries, teacher, { at, onBatch: (done) => heard.push(done) })).rejects.toMatchObject({
      code: "permission-denied",
    });
    expect(heard).toEqual([20]);
    expect(store.batches.map((batch) => batch.committed)).toEqual([true, false]);
    expect(store.batches[0].sets[0][1]).toMatchObject({ campaign: { emberkeep: mark } });
    expect(store.batches[0].sets[0][1]).not.toHaveProperty("course");
  });

  it("sends nothing when there is nothing to mark", async () => {
    vi.stubGlobal("window", {});
    await setMarks([], teacher, { at });
    expect(store.batches).toEqual([]);
  });

  it("takes one mark away with deleteField, and leaves the student's own progress alone", async () => {
    vi.stubGlobal("window", {});
    await removeMark("uid-ben", "course", "hello-world/first-words/say-hello", teacher);
    const [[path, fields, options]] = store.setDoc.mock.calls;
    expect(path).toBe("adjustments/uid-ben");
    expect(options).toEqual({ merge: true });
    expect(fields).toMatchObject({
      uid: "uid-ben",
      course: { "hello-world/first-words/say-hello": DELETE },
      updatedBy: "carter.weska@school.org",
    });
    expect(Object.keys(fields as object).sort()).toEqual(["course", "uid", "updatedAt", "updatedBy"]);
  });

  it("lists every student's marks, each under its document's id", async () => {
    vi.stubGlobal("window", {});
    const stamp = { updatedAt: at, updatedBy: mark.by };
    store.docs = [
      { id: "uid-ava", data: () => ({ uid: "uid-ava", campaign: { "emberkeep/l1": mark }, ...stamp }) },
      { id: "uid-ben", data: () => ({ uid: "someone-else", course: { "hello-world": mark }, ...stamp }) },
    ];
    const docs = await listAdjustments();
    expect(docs.map((doc) => doc.uid)).toEqual(["uid-ava", "uid-ben"]);
    expect(docs[0].campaign).toEqual({ "emberkeep/l1": mark });
    expect(docs[1].course).toEqual({ "hello-world": mark });
  });
});
