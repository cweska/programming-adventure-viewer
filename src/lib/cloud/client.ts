/**
 * Class accounts on Firebase: sign-in, the student's saved progress and the teacher's reads.
 *
 * Firestore layout (rules in firestore.rules):
 *   admins/{email}            exists = that account is a teacher (made by hand in the Firebase console)
 *   classrooms/{classroomId}  { name, joinCode, createdBy, createdAt }            teacher only
 *   joinCodes/{CODE}          { classroomId, name }                               a student may read one by its code
 *   progress/{uid}            one document per student, written only by that student (and the teacher)
 *
 * The Firebase SDK is loaded on first use, so a site built without Firebase settings never downloads it.
 */
import type { FirebaseApp } from "firebase/app";
import type { Auth, User } from "firebase/auth";
import type { Firestore } from "firebase/firestore";
import type { CourseProgress } from "../course/contracts";
import { cloudConfig, normalizeJoinCode, isValidJoinCode, STUDENT_LOGIN_DOMAIN, usernameEmail } from "./config";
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
  lastActiveAt?: string;
};

export type Classroom = { id: string; name: string; joinCode: string; createdBy: string; createdAt: string };

type Sdk = {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  authLib: typeof import("firebase/auth");
  storeLib: typeof import("firebase/firestore");
};

let sdkPromise: Promise<Sdk> | null = null;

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
      await authLib.setPersistence(auth, authLib.browserLocalPersistence);
      const db = storeLib.getFirestore(app);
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
  /** Set for a username account made by the teacher's script. */
  username: string | null;
  /** May save progress: a school Google account, or a username account the teacher made. */
  student: boolean;
  /** Listed in admins/{email}: sees every student's progress. */
  teacher: boolean;
};

export function usernameOf(email: string): string | null {
  const suffix = `@${STUDENT_LOGIN_DOMAIN}`;
  return email.toLowerCase().endsWith(suffix) ? email.slice(0, -suffix.length) : null;
}

/** Whether an email belongs to the school's Google Workspace (the rules check the same thing). */
export function onSchoolDomain(email: string, domain: string): boolean {
  return domain !== "" && email.toLowerCase().endsWith(`@${domain}`);
}

async function identityOf(sdk: Sdk, user: User): Promise<Identity> {
  const email = (user.email ?? "").toLowerCase();
  const token = await sdk.authLib.getIdTokenResult(user);
  const username = usernameOf(email);
  const domain = cloudConfig?.schoolDomain ?? "";
  const student = token.claims.student === true || (user.emailVerified && onSchoolDomain(email, domain));
  let teacher = false;
  if (email) {
    try {
      const snap = await sdk.storeLib.getDoc(sdk.storeLib.doc(sdk.db, "admins", email));
      teacher = snap.exists();
    } catch {
      teacher = false;
    }
  }
  const displayName = (user.displayName ?? "").trim() || username || email.split("@")[0] || "Student";
  return { uid: user.uid, email, displayName, username, student, teacher };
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
  const params: Record<string, string> = { prompt: "select_account" };
  if (cloudConfig?.schoolDomain) params.hd = cloudConfig.schoolDomain;
  provider.setCustomParameters(params);
  await sdk.authLib.signInWithPopup(sdk.auth, provider);
}

export async function signInWithUsername(username: string, password: string): Promise<void> {
  const sdk = await firebaseSdk();
  await sdk.authLib.signInWithEmailAndPassword(sdk.auth, usernameEmail(username), password);
}

export async function signOutOfClass(): Promise<void> {
  const sdk = await firebaseSdk();
  await sdk.authLib.signOut(sdk.auth);
}

/** A sign-in error in words an 8th grader can act on. */
export function signInMessage(error: unknown): string {
  const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
  switch (code) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
    case "auth/invalid-email":
      return "That username and password don't match. Check them on your card and try again.";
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

function identityFields(identity: Identity, placement: Placement) {
  return {
    uid: identity.uid,
    displayName: identity.displayName,
    email: identity.email,
    classroomId: placement.classroomId,
    classroomName: placement.classroomName,
    joinCode: placement.joinCode,
  };
}

async function writeOwn(identity: Identity, placement: Placement, patch: Partial<ProgressDoc>): Promise<void> {
  const sdk = await firebaseSdk();
  await sdk.storeLib.setDoc(
    sdk.storeLib.doc(sdk.db, "progress", identity.uid),
    { ...identityFields(identity, placement), ...patch, lastActiveAt: new Date().toISOString() },
    { merge: true },
  );
}

/** Look up a class by its join code and put the student in it. */
export async function joinClassroom(identity: Identity, codeValue: string, current: Placement): Promise<Placement> {
  const code = normalizeJoinCode(codeValue);
  if (!isValidJoinCode(code)) throw new Error("A join code is 4 to 20 letters and numbers. Check it and try again.");
  const sdk = await firebaseSdk();
  const snap = await sdk.storeLib.getDoc(sdk.storeLib.doc(sdk.db, "joinCodes", code));
  if (!snap.exists()) throw new Error("That join code does not match a class. Check it with your teacher.");
  const data = snap.data() as { classroomId: string; name: string };
  const placement = { classroomId: data.classroomId, classroomName: data.name, joinCode: code };
  if (placement.classroomId !== current.classroomId || placement.joinCode !== current.joinCode) {
    await writeOwn(identity, placement, {});
  }
  return placement;
}

export async function saveCourseProgress(identity: Identity, placement: Placement, progress: CourseProgress): Promise<void> {
  await writeOwn(identity, placement, {
    course: JSON.stringify(progress),
    courseSummary: summarizeCourse(progress),
    courseUpdatedAt: new Date().toISOString(),
  });
}

export async function saveCampaignProgress(
  identity: Identity,
  placement: Placement,
  moduleId: string,
  row: Omit<CampaignRow, "updatedAt">,
): Promise<void> {
  await writeOwn(identity, placement, {
    campaign: { [moduleId]: { ...row, updatedAt: new Date().toISOString() } },
  });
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
