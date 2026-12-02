/**
 * Class accounts on Firebase: sign-in, the student's saved progress and the teacher's reads.
 *
 * Firestore layout (rules in firestore.rules):
 *   admins/{email}            exists = that account is a teacher (made by hand in the Firebase console)
 *   classrooms/{classroomId}  { name, joinCode, createdBy, createdAt }            teacher only
 *   joinCodes/{CODE}          { classroomId, name }                               a student may read one by its code
 *   progress/{uid}            one document per student, written only by that student (and the teacher)
 *                             `imports` records work the student brought in from outside the class (imports.ts)
 *   adjustments/{uid}         a teacher's marks for one student (course/marks.ts), written only by teachers.
 *                             The student reads their own and sees the marks; they never go into progress/{uid}.
 *
 * The Firebase SDK is loaded on first use, so a site built without Firebase settings never downloads it.
 */
import type { FirebaseApp } from "firebase/app";
import type { Auth, User } from "firebase/auth";
import type { Firestore } from "firebase/firestore";
import type { CourseProgress } from "../course/contracts";
import type { TeacherMark } from "../course/marks";
import { cloudConfig, normalizeJoinCode, isValidJoinCode, SCHOOL_DOMAIN } from "./config";
import type { ImportRecords } from "./imports";
import { inBatches, markWrites, teacherMark, type MarkArea, type MarkEntry, type MarkingTeacher } from "./marking";
import { summarizeCourse, type CourseSummary } from "./merge";

export type CampaignRow = {
  lessonId: string;
  beatId: string;
  status: "in_progress" | "completed";
  latestCode: string;
  updatedAt: string;
};

/** The student's document. `course` is the Intro to Python progress as JSON text (one field, not thousands). */
export type ProgressDoc = {
  uid: string;
  displayName: string;
  email: string;
  classroomId: string;
  classroomName: string;
  joinCode: string;
  course?: string;
  courseSummary?: CourseSummary;
  courseUpdatedAt?: string;
  campaign?: Record<string, CampaignRow>;
  /** Work brought in from this computer, a shared computer or a progress file (the newest 20). */
  imports?: ImportRecords;
  lastActiveAt?: string;
};

export type Classroom = { id: string; name: string; joinCode: string; createdBy: string; createdAt: string };

/**
 * A teacher's marks for one student. `course` keys are course paths ("unit", "unit/item", "unit/item/exercise");
 * `campaign` keys are "module" or "module/lesson". Keys here are as the app uses them (fromStoredKey).
 */
export type AdjustmentsDoc = {
  uid: string;
  course?: Record<string, TeacherMark>;
  campaign?: Record<string, TeacherMark>;
  updatedAt: string;
  /** The email of the teacher who changed it last. */
  updatedBy: string;
};

type Sdk = {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  authLib: typeof import("firebase/auth");
  storeLib: typeof import("firebase/firestore");
};

let sdkPromise: Promise<Sdk> | null = null;

/** A made-up Google account for the emulator: `sub` is Google's id for it. */
export type EmulatorClaims = { sub: string; email: string; name?: string };

declare global {
  interface Window {
    /** Only in builds for the end-to-end tests (NEXT_PUBLIC_FIREBASE_EMULATORS=1). Resolves to the account's uid. */
    __emberkeepEmulator?: { signIn(claims: EmulatorClaims): Promise<string> };
  }
}

/** Firebase, set up once. Rejects when the site has no Firebase settings or runs outside a browser. */
export function firebaseSdk(): Promise<Sdk> {
  if (!cloudConfig) return Promise.reject(new Error("Class accounts are not set up on this site."));
  if (typeof window === "undefined") return Promise.reject(new Error("Class accounts only run in the browser."));
  if (!sdkPromise) {
    const config = cloudConfig;
    sdkPromise = (async () => {
      const [appLib, authLib, storeLib] = await Promise.all([
        import("firebase/app"),
        import("firebase/auth"),
        import("firebase/firestore"),
      ]);
      const app = appLib.getApps()[0] ?? appLib.initializeApp({
        apiKey: config.apiKey,
        authDomain: config.authDomain,
        projectId: config.projectId,
        appId: config.appId,
      });
      const auth = authLib.getAuth(app);
      // Written out in full so a normal build inlines it as "" and drops this code (CI checks the build for it).
      const emulators = process.env.NEXT_PUBLIC_FIREBASE_EMULATORS === "1";
      if (emulators) {
        // Before anything else touches auth: the SDK refuses to switch once it has talked to the real servers.
        // Without disableWarnings it pins a banner over the bottom of the page, and tests can't click under it.
        authLib.connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
      }
      await authLib.setPersistence(auth, authLib.browserLocalPersistence);
      const db = storeLib.getFirestore(app);
      if (emulators) {
        storeLib.connectFirestoreEmulator(db, "127.0.0.1", 8080);
        // The Google pop-up can't be driven in a test, so tests sign in with a made-up Google account instead.
        // The emulator accepts its claims as the token; the rest of the sign-in runs as usual.
        window.__emberkeepEmulator = {
          signIn: async (claims) => {
            const token = JSON.stringify({ ...claims, email_verified: true });
            const result = await authLib.signInWithCredential(auth, authLib.GoogleAuthProvider.credential(token));
            return result.user.uid;
          },
        };
      }
      return { app, auth, db, authLib, storeLib };
    })();
    sdkPromise.catch(() => {
      sdkPromise = null;
    });
  }
  return sdkPromise;
}

/* ------------------------------------------------------------------------------------------------ */
/* Who is signed in                                                                                  */
/* ------------------------------------------------------------------------------------------------ */

export type Identity = {
  uid: string;
  email: string;
  displayName: string;
  /** May save progress: a Google account on the school's domain, with an address Google has checked. */
  student: boolean;
  /** Listed in admins/{email}: sees every student's progress. */
  teacher: boolean;
};

/** Whether an email belongs to the school's Google Workspace (the rules check the same thing). */
export function onSchoolDomain(email: string, domain: string): boolean {
  return domain !== "" && email.toLowerCase().endsWith(`@${domain}`);
}

async function identityOf(sdk: Sdk, user: User): Promise<Identity> {
  const email = (user.email ?? "").toLowerCase();
  // The rules check the same two things, so the browser never offers a save the class would refuse.
  const student = user.emailVerified && onSchoolDomain(email, SCHOOL_DOMAIN);
  let teacher = false;
  if (email) {
    try {
      const snap = await sdk.storeLib.getDoc(sdk.storeLib.doc(sdk.db, "admins", email));
      teacher = snap.exists();
    } catch {
      teacher = false;
    }
  }
  const displayName = (user.displayName ?? "").trim() || email.split("@")[0] || "Student";
  return { uid: user.uid, email, displayName, student, teacher };
}

export async function watchSignIn(listener: (identity: Identity | null) => void): Promise<() => void> {
  const sdk = await firebaseSdk();
  return sdk.authLib.onAuthStateChanged(sdk.auth, (user) => {
    if (!user) {
      listener(null);
      return;
    }
    identityOf(sdk, user).then(listener, () => listener(null));
  });
}

export async function signInWithSchoolGoogle(): Promise<void> {
  const sdk = await firebaseSdk();
  const provider = new sdk.authLib.GoogleAuthProvider();
  // `hd` only narrows Google's account list to school accounts. The rules are what keep other accounts out.
  const params: Record<string, string> = { prompt: "select_account" };
  if (SCHOOL_DOMAIN) params.hd = SCHOOL_DOMAIN;
  provider.setCustomParameters(params);
  await sdk.authLib.signInWithPopup(sdk.auth, provider);
}

export async function signOutOfClass(): Promise<void> {
  const sdk = await firebaseSdk();
  await sdk.authLib.signOut(sdk.auth);
}

/** A sign-in error in words an 8th grader can act on. */
export function signInMessage(error: unknown): string {
  const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
  switch (code) {
    case "auth/too-many-requests":
      return "Too many tries. Wait a minute, then try again.";
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
      return "The sign-in window closed before you finished. Try again.";
    case "auth/popup-blocked":
      return "The browser blocked the sign-in window. Allow pop-ups for this site, then try again.";
    case "auth/network-request-failed":
      return "No internet connection. Check the Wi-Fi, then try again.";
    case "auth/unauthorized-domain":
      return "This site isn't allowed to sign in yet. Tell your teacher.";
    // Google sign-in is off in the Firebase project, or new accounts aren't allowed to sign up.
    case "auth/admin-restricted-operation":
    case "auth/operation-not-allowed":
      return "This site isn't set up for sign-in yet. Tell your teacher.";
    case "auth/user-disabled":
      return "This account is turned off. Tell your teacher.";
    default:
      return "Sign-in didn't work. Try again, or tell your teacher.";
  }
}

/* ------------------------------------------------------------------------------------------------ */
/* The student's own document                                                                        */
/* ------------------------------------------------------------------------------------------------ */

export async function readOwnProgress(uid: string): Promise<ProgressDoc | null> {
  const sdk = await firebaseSdk();
  const snap = await sdk.storeLib.getDoc(sdk.storeLib.doc(sdk.db, "progress", uid));
  return snap.exists() ? (snap.data() as ProgressDoc) : null;
}

type Placement = { classroomId: string; classroomName: string; joinCode: string };

function identityFields(identity: Identity, placement: Placement | null) {
  const fields = { uid: identity.uid, displayName: identity.displayName, email: identity.email };
  if (!placement) return fields;
  return {
    ...fields,
    classroomId: placement.classroomId,
    classroomName: placement.classroomName,
    joinCode: placement.joinCode,
  };
}

/**
 * The one way a student writes their own document. Nested maps (like `campaign`) merge, so a patch with one
 * module's row leaves the other modules alone. With `placement` null the class isn't sent and the document keeps
 * the class it has: another tab may have joined a class this tab hasn't heard about. `dropImports` names old import
 * records to remove in the same write, so the document keeps only the newest.
 */
export async function saveOwnProgress(
  identity: Identity,
  placement: Placement | null,
  patch: Partial<ProgressDoc>,
  dropImports: readonly string[] = [],
): Promise<void> {
  const sdk = await firebaseSdk();
  const fields: Record<string, unknown> = { ...identityFields(identity, placement), ...patch };
  if (dropImports.length > 0) {
    const gone = Object.fromEntries(dropImports.map((id) => [id, sdk.storeLib.deleteField()]));
    fields.imports = { ...patch.imports, ...gone };
  }
  await sdk.storeLib.setDoc(
    sdk.storeLib.doc(sdk.db, "progress", identity.uid),
    { ...fields, lastActiveAt: new Date().toISOString() },
    { merge: true },
  );
}

/** The course fields of a student's document, for a write. */
export function courseFields(
  progress: CourseProgress,
): Pick<ProgressDoc, "course" | "courseSummary" | "courseUpdatedAt"> {
  return {
    course: JSON.stringify(progress),
    courseSummary: summarizeCourse(progress),
    courseUpdatedAt: new Date().toISOString(),
  };
}

/**
 * Look up a class by its join code and put the student in it. `patch` rides along in the same write (the course,
 * when the class copy is behind). `wrote` is false when the student was already in that class, so nothing was sent.
 */
export async function joinClassroom(
  identity: Identity,
  codeValue: string,
  current: Placement,
  patch: Partial<ProgressDoc> = {},
): Promise<{ placement: Placement; wrote: boolean }> {
  const code = normalizeJoinCode(codeValue);
  if (!isValidJoinCode(code)) throw new Error("A join code is 4 to 20 letters and numbers. Check it and try again.");
  const sdk = await firebaseSdk();
  const snap = await sdk.storeLib.getDoc(sdk.storeLib.doc(sdk.db, "joinCodes", code));
  if (!snap.exists()) throw new Error("That join code does not match a class. Check it with your teacher.");
  const data = snap.data() as { classroomId: string; name: string };
  const placement = { classroomId: data.classroomId, classroomName: data.name, joinCode: code };
  if (placement.classroomId === current.classroomId && placement.joinCode === current.joinCode) {
    return { placement, wrote: false };
  }
  await saveOwnProgress(identity, placement, patch);
  return { placement, wrote: true };
}

/* ------------------------------------------------------------------------------------------------ */
/* The teacher's reads and writes                                                                    */
/* ------------------------------------------------------------------------------------------------ */

export async function listClassrooms(): Promise<Classroom[]> {
  const sdk = await firebaseSdk();
  const snap = await sdk.storeLib.getDocs(sdk.storeLib.collection(sdk.db, "classrooms"));
  const rooms = snap.docs.map((entry) => ({ id: entry.id, ...(entry.data() as Omit<Classroom, "id">) }));
  return rooms.sort((left, right) => left.name.localeCompare(right.name));
}

export async function createClassroom(name: string, codeValue: string, teacherEmail: string): Promise<Classroom> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Give the class a name.");
  const code = normalizeJoinCode(codeValue);
  if (!isValidJoinCode(code)) throw new Error("Use 4 to 20 letters, numbers or dashes for the join code.");
  const sdk = await firebaseSdk();
  const { doc, collection, runTransaction } = sdk.storeLib;
  const room = doc(collection(sdk.db, "classrooms"));
  const codeRef = doc(sdk.db, "joinCodes", code);
  const created: Classroom = {
    id: room.id,
    name: trimmed,
    joinCode: code,
    createdBy: teacherEmail,
    createdAt: new Date().toISOString(),
  };
  await runTransaction(sdk.db, async (transaction) => {
    const taken = await transaction.get(codeRef);
    if (taken.exists()) throw new Error("That join code is already used by another class.");
    transaction.set(room, { name: created.name, joinCode: code, createdBy: teacherEmail, createdAt: created.createdAt });
    transaction.set(codeRef, { classroomId: room.id, name: created.name });
  });
  return created;
}

/** Every student's document, or one class's. "none" lists students who signed in but never joined a class. */
export async function listProgress(classroomId: string | "all" | "none"): Promise<ProgressDoc[]> {
  const sdk = await firebaseSdk();
  const { collection, getDocs, query, where } = sdk.storeLib;
  const base = collection(sdk.db, "progress");
  const snap =
    classroomId === "all"
      ? await getDocs(base)
      : await getDocs(query(base, where("classroomId", "==", classroomId === "none" ? "" : classroomId)));
  return snap.docs.map((entry) => entry.data() as ProgressDoc);
}

/* ------------------------------------------------------------------------------------------------ */
/* Teacher marks                                                                                     */
/* ------------------------------------------------------------------------------------------------ */

/**
 * How many students' marks bulk marking writes in one batch. Each write's rules read the teacher list, and a batch
 * may make 20 such reads. The rules tests (firebase/rules-test, "a teacher marks 40 students in one batch") passed
 * with 40, so this is half of that, and still safe if every write reads the list again.
 */
export const MARK_BATCH_SIZE = 20;

/**
 * A mark's key as Firestore stores it inside the `course` or `campaign` map. The rules tests show a key with "/" in
 * it can be written with setDoc(..., {merge: true}) and removed with deleteField(), so it is stored as it is. (Never
 * as a dotted field path in updateDoc: the SDK refuses "/" there.) If that ever changes, this pair is the one place
 * to change.
 */
export function toStoredKey(key: string): string {
  return key;
}

/** The app's key for a key read from Firestore (the other half of toStoredKey). */
export function fromStoredKey(stored: string): string {
  return stored;
}

function fromStoredMarks(value: unknown): Record<string, TeacherMark> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return Object.fromEntries(
    Object.entries(value as Record<string, TeacherMark>).map(([key, mark]) => [fromStoredKey(key), mark]),
  );
}

function toStoredMarks<T>(marks: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(marks).map(([key, mark]) => [toStoredKey(key), mark]));
}

/** A marks document as the app uses it. Its uid is the document's id, whatever the fields say. */
function fromStoredDoc(id: string, data: AdjustmentsDoc): AdjustmentsDoc {
  return { ...data, uid: id, course: fromStoredMarks(data.course), campaign: fromStoredMarks(data.campaign) };
}

/**
 * Listens to one student's marks: `onDoc` hears the document now and after every change (null while there is none).
 * Each change costs one read. `onError` hears why it stopped (for example, rules that don't have marks yet), and no
 * more changes come after it. Resolves to the way to stop listening.
 */
export async function watchAdjustments(
  uid: string,
  onDoc: (doc: AdjustmentsDoc | null) => void,
  onError: (error: unknown) => void,
): Promise<() => void> {
  const sdk = await firebaseSdk();
  return sdk.storeLib.onSnapshot(
    sdk.storeLib.doc(sdk.db, "adjustments", uid),
    (snap) => {
      if (!snap.exists()) {
        onDoc(null);
        return;
      }
      onDoc(fromStoredDoc(uid, snap.data() as AdjustmentsDoc));
    },
    onError,
  );
}

/** Every student's marks document (teachers only). One read per document. */
export async function listAdjustments(): Promise<AdjustmentsDoc[]> {
  const sdk = await firebaseSdk();
  const snap = await sdk.storeLib.getDocs(sdk.storeLib.collection(sdk.db, "adjustments"));
  return snap.docs.map((entry) => fromStoredDoc(entry.id, entry.data() as AdjustmentsDoc));
}

/**
 * Marks each entry complete for its student, as `teacher`. Each student's marks go in one write that merges into
 * their document, so marks already there stay. Students go MARK_BATCH_SIZE to a batch, and `onBatch` hears how many
 * students are done after each one. A batch that fails stops the rest: the batches before it are saved. Resolves to
 * the mark written. While the browser is offline nothing fails: each write waits until the connection is back (the
 * Teacher view says so), and is lost if the page closes first. The same goes for removeMark.
 */
export async function setMarks(
  entries: readonly MarkEntry[],
  teacher: MarkingTeacher,
  options: { at?: string; onBatch?: (written: number, total: number) => void } = {},
): Promise<TeacherMark> {
  const at = options.at ?? new Date().toISOString();
  const mark = teacherMark(teacher, at);
  const writes = markWrites(entries, mark);
  if (writes.length === 0) return mark;
  const sdk = await firebaseSdk();
  const { doc, writeBatch } = sdk.storeLib;
  let written = 0;
  for (const group of inBatches(writes, MARK_BATCH_SIZE)) {
    const batch = writeBatch(sdk.db);
    for (const write of group) {
      batch.set(
        doc(sdk.db, "adjustments", write.uid),
        {
          uid: write.uid,
          ...(write.course ? { course: toStoredMarks(write.course) } : {}),
          ...(write.campaign ? { campaign: toStoredMarks(write.campaign) } : {}),
          updatedAt: at,
          updatedBy: mark.by,
        },
        { merge: true },
      );
    }
    await batch.commit();
    written += group.length;
    options.onBatch?.(written, writes.length);
  }
  return mark;
}

/**
 * Takes one mark away, whichever teacher made it. Only that key goes; the student's own progress (progress/{uid})
 * is never touched, so what they did themselves is all that is left.
 */
export async function removeMark(uid: string, area: MarkArea, key: string, teacher: MarkingTeacher): Promise<void> {
  const sdk = await firebaseSdk();
  await sdk.storeLib.setDoc(
    sdk.storeLib.doc(sdk.db, "adjustments", uid),
    {
      uid,
      [area]: { [toStoredKey(key)]: sdk.storeLib.deleteField() },
      updatedAt: new Date().toISOString(),
      updatedBy: teacher.email.trim().toLowerCase(),
    },
    { merge: true },
  );
}
