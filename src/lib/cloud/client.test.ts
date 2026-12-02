import { afterEach, describe, expect, it, vi } from "vitest";
import { onSchoolDomain, saveOwnProgress, signInMessage, type Identity } from "./client";
import { SCHOOL_DOMAIN } from "./config";

/** The Firestore calls a save makes. `deleteField()` stands in as a marker the test can find. */
const store = vi.hoisted(() => ({ setDoc: vi.fn(async (..._args: unknown[]) => undefined) }));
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
