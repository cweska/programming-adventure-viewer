/**
 * Firestore rules tests for class accounts. Runs against the emulator, apart from `npm test`:
 *   cd firebase/rules-test && npm install && npm test
 * (needs Java for the emulator). `npm test` first copies the school domain from firebase/school.json into the rules.
 */
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, getDoc, getDocs, collection, query, where, setDoc, deleteDoc, deleteField } from "firebase/firestore";

let env;

// Every school address is built from the one domain setting, so these tests follow it when it changes.
const { domain } = JSON.parse(readFileSync(new URL("../school.json", import.meta.url), "utf8"));
const school = (name) => `${name}@${domain}`;

const ava = { email: school("ava.r"), email_verified: true, name: "Ava R" };
// Old username accounts had a `student` claim and no school address. They can't save any more.
const zed = { email: "zed@students.invalid", email_verified: false, student: true };
const outsider = { email: "someone@gmail.com", email_verified: true };
const selfMade = { email: "fake@students.invalid", email_verified: false };
// A school address that Google hasn't checked isn't proof of anything.
const unverified = { email: school("ben"), email_verified: false };
const teacher = { email: school("carter.weska"), email_verified: true };

function own(uid, token, patch = {}) {
  return {
    uid,
    displayName: token.name ?? "Student",
    email: token.email,
    classroomId: "",
    classroomName: "",
    joinCode: "",
    lastActiveAt: "2026-12-01T00:00:00Z",
    ...patch,
  };
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-emberkeep",
    firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8") },
  });
});

after(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "admins", teacher.email), {});
    await setDoc(doc(db, "classrooms", "c1"), { name: "Tech 3", joinCode: "EMBER3" });
    await setDoc(doc(db, "joinCodes", "EMBER3"), { classroomId: "c1", name: "Tech 3" });
    await setDoc(doc(db, "progress", "other"), own("other", { email: school("other") }));
  });
});

describe("students", () => {
  it("a school Google account saves its own progress", async () => {
    const db = env.authenticatedContext("ava", ava).firestore();
    await assertSucceeds(setDoc(doc(db, "progress", "ava"), own("ava", ava, { course: "{}" })));
    await assertSucceeds(getDoc(doc(db, "progress", "ava")));
  });

  it("a `student` claim without a school Google address can't save", async () => {
    const db = env.authenticatedContext("zed", zed).firestore();
    await assertFails(setDoc(doc(db, "progress", "zed"), own("zed", zed)));
    await assertFails(getDoc(doc(db, "joinCodes", "EMBER3")));
  });

  it("an account from outside the school, or one a student made themselves, can't save", async () => {
    const gmail = env.authenticatedContext("g", outsider).firestore();
    await assertFails(setDoc(doc(gmail, "progress", "g"), own("g", outsider)));
    const fake = env.authenticatedContext("f", selfMade).firestore();
    await assertFails(setDoc(doc(fake, "progress", "f"), own("f", selfMade)));
    const unchecked = env.authenticatedContext("b", unverified).firestore();
    await assertFails(setDoc(doc(unchecked, "progress", "b"), own("b", unverified)));
    const nobody = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(nobody, "progress", "other")));
  });

  it("a student can't read or write another student's progress", async () => {
    const db = env.authenticatedContext("ava", ava).firestore();
    await assertFails(getDoc(doc(db, "progress", "other")));
    await assertFails(setDoc(doc(db, "progress", "other"), own("other", ava)));
    await assertFails(setDoc(doc(db, "progress", "ava"), own("other", ava)));
    await assertFails(getDocs(collection(db, "progress")));
  });

  it("joins a class only with its real join code", async () => {
    const db = env.authenticatedContext("ava", ava).firestore();
    await assertSucceeds(getDoc(doc(db, "joinCodes", "EMBER3")));
    await assertFails(getDocs(collection(db, "joinCodes")));
    await assertSucceeds(
      setDoc(doc(db, "progress", "ava"), own("ava", ava, { classroomId: "c1", classroomName: "Tech 3", joinCode: "EMBER3" })),
    );
    await assertFails(
      setDoc(doc(db, "progress", "ava"), own("ava", ava, { classroomId: "c2", classroomName: "Other", joinCode: "EMBER3" })),
    );
    await assertFails(
      setDoc(doc(db, "progress", "ava"), own("ava", ava, { classroomId: "c1", classroomName: "Tech 3", joinCode: "GUESS1" })),
    );
  });

  it("a save that leaves the class out keeps the class the document has", async () => {
    const db = env.authenticatedContext("ava", ava).firestore();
    const ref = doc(db, "progress", "ava");
    // A brand-new document must say which class it is in (the app sends the class until the document exists).
    const { classroomId: _c, classroomName: _n, joinCode: _j, ...noClass } = own("ava", ava, { course: "{}" });
    await assertFails(setDoc(ref, noClass, { merge: true }));
    await assertSucceeds(
      setDoc(ref, own("ava", ava, { classroomId: "c1", classroomName: "Tech 3", joinCode: "EMBER3" })),
    );
    // Later saves (another tab's, say) leave the class out, and the class stays.
    await assertSucceeds(setDoc(ref, { ...noClass, course: "{\"v\":2}" }, { merge: true }));
    const saved = (await getDoc(ref)).data();
    if (saved?.classroomId !== "c1" || saved?.joinCode !== "EMBER3" || saved?.course !== '{"v":2}') {
      throw new Error(`The class or the course didn't stay: ${JSON.stringify(saved)}`);
    }
  });

  it("records work brought in from outside the account, and drops old records in the same write", async () => {
    const db = env.authenticatedContext("ava", ava).firestore();
    const ref = doc(db, "progress", "ava");
    const record = (minute) => ({
      at: `2026-12-02T10:${minute}:00.000Z`,
      source: "this-computer",
      tasksDone: 12,
      quizzes: 3,
      campaign: 1,
    });
    await assertSucceeds(setDoc(ref, own("ava", ava, { course: "{}", imports: { "20261202104100000": record(41) } })));
    const newer = { ...record(42), source: "file", fileOwner: school("ben") };
    await assertSucceeds(
      setDoc(
        ref,
        { ...own("ava", ava), imports: { "20261202104200000": newer, "20261202104100000": deleteField() } },
        { merge: true },
      ),
    );
    const saved = (await getDoc(ref)).data();
    if (Object.keys(saved?.imports ?? {}).join() !== "20261202104200000") {
      throw new Error(`The old record should be gone and the new one kept: ${JSON.stringify(saved?.imports)}`);
    }
  });

  it("refuses more import records than the cap", async () => {
    const db = env.authenticatedContext("ava", ava).firestore();
    const many = (count) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, n) => [`2026120210${String(n).padStart(4, "0")}000`, { at: "x" }]),
      );
    await assertSucceeds(setDoc(doc(db, "progress", "ava"), own("ava", ava, { imports: many(30) })));
    await assertFails(setDoc(doc(db, "progress", "ava"), own("ava", ava, { imports: many(31) })));
    await assertFails(setDoc(doc(db, "progress", "ava"), own("ava", ava, { imports: "not a map" })));
  });

  it("can't add fields, fake an email, or see classes and the teacher list", async () => {
    const db = env.authenticatedContext("ava", ava).firestore();
    await assertFails(setDoc(doc(db, "progress", "ava"), { ...own("ava", ava), grade: "A" }));
    await assertFails(setDoc(doc(db, "progress", "ava"), own("ava", { ...ava, email: teacher.email })));
    await assertFails(getDoc(doc(db, "classrooms", "c1")));
    await assertFails(getDoc(doc(db, "admins", teacher.email)));
    await assertSucceeds(getDoc(doc(db, "admins", ava.email)));
    await assertFails(setDoc(doc(db, "admins", ava.email), {}));
    await assertFails(setDoc(doc(db, "joinCodes", "MINE1"), { classroomId: "c1", name: "x" }));
  });
});

describe("the teacher", () => {
  it("reads every student, makes classes and join codes", async () => {
    const db = env.authenticatedContext("t", teacher).firestore();
    await assertSucceeds(getDoc(doc(db, "admins", teacher.email)));
    await assertSucceeds(getDocs(collection(db, "progress")));
    await assertSucceeds(getDocs(query(collection(db, "progress"), where("classroomId", "==", "c1"))));
    await assertSucceeds(setDoc(doc(db, "classrooms", "c2"), { name: "Tech 3B", joinCode: "EMBER4" }));
    await assertSucceeds(setDoc(doc(db, "joinCodes", "EMBER4"), { classroomId: "c2", name: "Tech 3B" }));
    await assertSucceeds(getDocs(collection(db, "classrooms")));
    await assertSucceeds(deleteDoc(doc(db, "progress", "other")));
  });

  it("an unverified address that looks like the teacher's is not the teacher", async () => {
    const db = env.authenticatedContext("x", { email: teacher.email, email_verified: false }).firestore();
    await assertFails(getDocs(collection(db, "progress")));
    await assertFails(setDoc(doc(db, "joinCodes", "EMBER9"), { classroomId: "c1", name: "x" }));
  });
});
