/**
 * Class accounts end to end: the real site (emulator build) against the Firebase emulators, with the real rules.
 * Run with `npm run test:e2e:cloud` (see playwright.cloud.config.ts). Every test starts from an empty project.
 *
 * Nothing here loads Python: the course is checked on the unit and article pages, the campaign with Forward.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import {
  browserItem,
  hideTab,
  readDoc,
  reset,
  school,
  seed,
  seedBrowser,
  showTab,
  signIn,
  type Account,
} from "./emulator";

const ava: Account = { sub: "google-ava", email: school("ava.reyes"), name: "Ava Reyes" };
const ben: Account = { sub: "google-ben", email: school("ben.kim"), name: "Ben Kim" };
const teacher: Account = { sub: "google-carter", email: school("carter.weska"), name: "Carter Weska" };

const CLASS = { id: "c1", name: "Tech 3", code: "EMBER3" };

type RawModule = { id: string; title: string; lessons: { id: string; beats: { id: string }[] }[] };

function moduleFile(file: string): RawModule {
  return JSON.parse(readFileSync(path.join(process.cwd(), "content/modules", file), "utf8")) as RawModule;
}

const EMBERKEEP = moduleFile("emberkeep/first-words.json");
const LEYLINES = moduleFile("leylines-awaken/module.json");
const FIRST_WORDS = EMBERKEEP.lessons[0];
const LEYLINES_LESSON = LEYLINES.lessons[0];

/** One Unit 1 task done, in this browser's course progress. */
const TASK = "hello-world/words-in-quotes/press-run";
const COURSE = {
  version: 1,
  exercises: { [TASK]: { code: 'print("Hello")', passed: ["run"], done: true, hintsUsed: {}, failedRuns: 0 } },
  quizzes: {},
  read: {},
  testedOut: {},
  settings: {},
};

/** A campaign module's save in this browser, at `beatId` of its first lesson. */
function playSave(module: RawModule, beatIndex: number, completed: boolean) {
  const lesson = module.lessons[0];
  const beatId = lesson.beats[beatIndex].id;
  return {
    version: 1,
    moduleId: module.id,
    lessonId: lesson.id,
    beatId,
    reachedBeatId: beatId,
    frontierBeatId: beatId,
    completed,
    passed: lesson.beats.slice(0, beatIndex).map((beat) => beat.id),
    code: { [beatId]: 'print("keeper")' },
    savedAt: "2026-12-01T10:00:00.000Z",
  };
}

/** Work done on this computer before anyone signed in: a course task, Emberkeep part 3, Leylines finished. */
const WORK_BEFORE_SIGN_IN: Record<string, string> = {
  "intro-python:v1": JSON.stringify(COURSE),
  [`emberkeep-autosave:${EMBERKEEP.id}`]: JSON.stringify(playSave(EMBERKEEP, 2, false)),
  [`emberkeep-autosave:${LEYLINES.id}`]: JSON.stringify(playSave(LEYLINES, LEYLINES_LESSON.beats.length - 1, true)),
};
const WORK_TEXT =
  `Intro to Python: Unit 1, 1 task done; ${LEYLINES.title}: finished; ` +
  `${EMBERKEEP.title}: part 3 of ${FIRST_WORDS.beats.length}`;

type ImportRecord = { source: string; tasksDone: number; quizzes: number; campaign: number; fileOwner?: string };

type ProgressFields = {
  course?: string;
  campaign?: Record<string, { lessonId: string; beatId: string; status: string }>;
  imports?: Record<string, ImportRecord>;
  classroomId?: string;
};

async function progressOf(uid: string): Promise<ProgressFields | null> {
  return (await readDoc(`progress/${uid}`)) as ProgressFields | null;
}

type Course = {
  exercises?: Record<string, { done?: boolean }>;
  read?: Record<string, boolean>;
  testedOut?: Record<string, boolean>;
  readiness?: Record<string, unknown>;
};

/** The course in a student's class document, read back from its JSON text. */
function courseIn(doc: ProgressFields | null): Course | null {
  return doc?.course ? (JSON.parse(doc.course) as Course) : null;
}

/**
 * For a student who did nothing herself: no task, test-out or Readiness Check date in her own progress, in this
 * browser or in her class copy. Hiding the tab writes both at once, so a mark copied into them shows up here.
 */
async function expectNothingOfHerOwn(page: Page, uid: string) {
  await hideTab(page);
  const own = JSON.parse((await browserItem(page, "intro-python:v1")) ?? "null") as Course | null;
  // The class write starts when the tab hides. Give it time to arrive.
  await page.waitForTimeout(2_000);
  for (const course of [own, courseIn(await progressOf(uid))]) {
    expect(course?.exercises ?? {}).toEqual({});
    expect(course?.testedOut ?? {}).toEqual({});
    expect(course?.readiness ?? {}).toEqual({});
  }
  await showTab(page);
}

function taskDone(doc: ProgressFields | null): boolean {
  return courseIn(doc)?.exercises?.[TASK]?.done === true;
}

/** The class doc has the work from WORK_BEFORE_SIGN_IN, and one import record for it. */
async function expectImported(uid: string, source: string) {
  await expect.poll(async () => taskDone(await progressOf(uid))).toBe(true);
  const doc = await progressOf(uid);
  expect(doc?.campaign?.[EMBERKEEP.id]).toMatchObject({
    lessonId: FIRST_WORDS.id,
    beatId: FIRST_WORDS.beats[2].id,
    status: "in_progress",
  });
  expect(doc?.campaign?.[LEYLINES.id]).toMatchObject({ lessonId: LEYLINES_LESSON.id, status: "completed" });
  const records = Object.values(doc?.imports ?? {});
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ source, tasksDone: 1, quizzes: 0, campaign: 2 });
}

/** A second computer (its own browser storage), with the teacher signed in on the Teacher view. */
async function openTeacherView(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/teacher");
  await signIn(page, teacher);
  await expect(page.getByTestId("teacher-table")).toBeVisible();
  return page;
}

/** Opens one student's row in the Teacher view (one row is open at a time). */
async function openStudent(page: Page, account: Account, uid: string) {
  await page.getByTestId("teacher-table").getByRole("button", { name: account.name }).click();
  await expect(page.getByTestId(`mark-tree-${uid}`)).toBeVisible();
}

/** Opens a unit's or module's list in the open student's marks (clicking its name, not its button). */
async function openGroup(page: Page, uid: string, area: "course" | "campaign", key: string) {
  const summary = page
    .getByTestId(`mark-tree-${uid}`)
    .locator("details.mark-group > summary")
    .filter({ has: page.getByTestId(`mark-line-${area}-${key}`) });
  await summary.locator(".mark-name").click();
}

/** What the account strip tells the student. */
function accountAlert(page: Page) {
  return page.getByTestId("account-bar").getByRole("alert");
}

async function joinClass(page: Page) {
  await page.getByLabel("Class join code").fill(CLASS.code);
  await page.getByRole("button", { name: "Join class" }).click();
  await expect(page.getByTestId("account-name")).toContainText(CLASS.name);
}

test.beforeEach(async () => {
  await reset();
  // The admin list is read at sign-in, so the teacher is on it before anyone signs in.
  await seed(`admins/${teacher.email}`, {});
  await seed(`classrooms/${CLASS.id}`, {
    name: CLASS.name,
    joinCode: CLASS.code,
    createdBy: teacher.email,
    createdAt: "2026-12-01T08:00:00.000Z",
  });
  await seed(`joinCodes/${CLASS.code}`, { classroomId: CLASS.id, name: CLASS.name });
});

test("work saved before signing in goes into the account when the student says it is theirs", async ({
  page,
  browser,
}) => {
  await page.goto("/intro-python");
  await seedBrowser(page, WORK_BEFORE_SIGN_IN);
  const uid = await signIn(page, ava);

  // The page waits for the answer: nothing may be added to work that may not be hers.
  const prompt = page.getByTestId("claim-prompt");
  await expect(prompt).toContainText(
    `This computer has saved work from before you signed in: ${WORK_TEXT}. Is it yours?`,
  );
  await expect(page.getByTestId("claim-gate")).toHaveAttribute("inert", "");
  expect(await progressOf(uid)).toBeNull();

  await page.getByTestId("claim-yes").click();
  await expect(prompt).toHaveCount(0);
  await expect(page.getByTestId("claim-gate")).not.toHaveAttribute("inert", "");
  // One write, at once: the course, both modules, and a record of what came in.
  await expectImported(uid, "this-computer");
  expect(await browserItem(page, "emberkeep-cloud-owner")).toBe(uid);

  // The teacher sees that some of Ava's work came from outside her account.
  const teacherPage = await openTeacherView(browser);
  await expect(teacherPage.getByTestId(`imported-${uid}`)).toHaveText("Imported");
  await openStudent(teacherPage, ava, uid);
  await expect(teacherPage.getByTestId(`imports-${uid}`)).toContainText(
    "from this computer: 1 task, 0 quizzes, 2 adventures",
  );
  await teacherPage.context().close();
});

test("on a shared computer, work one student says isn't hers is kept for the student who says it is", async ({
  page,
}) => {
  await page.goto("/intro-python");
  await seedBrowser(page, WORK_BEFORE_SIGN_IN);
  const avaUid = await signIn(page, ava);
  await expect(page.getByTestId("claim-prompt")).toContainText(WORK_TEXT);

  // "No" sets the work aside on this computer, and the page starts fresh for Ava.
  await page.getByTestId("claim-no").click();
  await expect(accountAlert(page)).toHaveText("OK. It stays on this computer for the student it belongs to.");
  await expect(page.getByTestId("account-name")).toContainText(ava.name);
  await expect(page.getByTestId("claim-prompt")).toHaveCount(0);
  expect(await browserItem(page, "intro-python:v1")).toBeNull();
  expect(taskDone(await progressOf(avaUid))).toBe(false);

  // Signing out clears the computer for the next student; the set-aside work stays.
  await page.getByTestId("signout").click();
  await expect(accountAlert(page)).toHaveText("Signed out. Your work is saved to your class.");
  expect(await browserItem(page, "emberkeep-cloud-owner")).toBeNull();

  const benUid = await signIn(page, ben);
  const prompt = page.getByTestId("claim-prompt");
  await expect(prompt).toContainText(`Someone set aside saved work on this computer: ${WORK_TEXT}. Is it yours?`);
  await page.getByTestId("claim-yes").click();
  // The work comes back into this browser, the page starts fresh, and the sync sends it with its record.
  await expect(prompt).toHaveCount(0);
  await expectImported(benUid, "set-aside");
  expect(await browserItem(page, "emberkeep-set-aside")).toBeNull();
  expect(taskDone(await progressOf(avaUid))).toBe(false);
});

test("a teacher's marks show on the student's unit page as they are made and undone", async ({ page, browser }) => {
  const unitPage = "/intro-python/hello-world";
  const markedTask = "hello-world/before-the-first-spell/what-an-error-looks-like";
  const markedPart = "hello-world/boxes-with-labels/keyboard-symbols";
  const markedItem = "hello-world/words-in-quotes";
  await page.goto(unitPage);
  const uid = await signIn(page, ava);
  await joinClass(page);
  for (const item of ["before-the-first-spell", "boxes-with-labels", "words-in-quotes"]) {
    await expect(page.getByTestId(`item-status-${item}`)).toHaveAttribute("data-status", "not-started");
  }

  const teacherPage = await openTeacherView(browser);
  await openStudent(teacherPage, ava, uid);
  await openGroup(teacherPage, uid, "course", "hello-world");
  // A lesson's only task (so the whole lesson counts as done), one task of a lesson of eight, and a whole lesson.
  for (const key of [markedTask, markedPart, markedItem]) {
    await teacherPage.getByTestId(`mark-course-${key}`).click();
    await expect(teacherPage.getByTestId(`undo-course-${key}`)).toBeVisible();
  }
  await expect(teacherPage.getByTestId(`mark-line-course-${markedItem}`)).toContainText(`Marked by ${teacher.name}`);

  // The student's page was never reloaded: the marks arrive by themselves.
  for (const item of ["before-the-first-spell", "words-in-quotes"]) {
    await expect(page.getByTestId(`item-status-${item}`)).toHaveAttribute("data-status", "done");
    await expect(page.getByTestId(`item-marked-${item}`)).toHaveText("Marked by your teacher");
    await expect(page.getByTestId(`item-row-${item}`)).toHaveAttribute("data-marked", "true");
  }
  // One task of eight starts the lesson. It doesn't finish it.
  await expect(page.getByTestId("item-status-boxes-with-labels")).toHaveAttribute("data-status", "in-progress");
  await expect(page.getByTestId("item-marked-boxes-with-labels")).toHaveCount(0);
  const marks = (await readDoc(`adjustments/${uid}`)) as { course?: Record<string, { by: string }> } | null;
  expect(Object.keys(marks?.course ?? {}).sort()).toEqual([markedTask, markedPart, markedItem].sort());
  expect(marks?.course?.[markedItem]?.by).toBe(teacher.email);
  // Marks never go into the student's own progress.
  await expectNothingOfHerOwn(page, uid);

  // Undo gives the student back exactly what they did themselves.
  await teacherPage.getByTestId(`undo-course-${markedItem}`).click();
  await expect(teacherPage.getByTestId(`mark-course-${markedItem}`)).toBeVisible();
  await expect(page.getByTestId("item-status-words-in-quotes")).toHaveAttribute("data-status", "not-started");
  await expect(page.getByTestId("item-marked-words-in-quotes")).toHaveCount(0);
  await expect(page.getByTestId("item-status-before-the-first-spell")).toHaveAttribute("data-status", "done");
  await expect
    .poll(async () =>
      Object.keys(((await readDoc(`adjustments/${uid}`)) as { course?: object } | null)?.course ?? {}).sort(),
    )
    .toEqual([markedTask, markedPart].sort());

  // A whole unit, on the one unit page that saves something by itself: the Readiness Check's date, once the
  // student has done its core. A unit the teacher marked is done for her, but she hasn't done it herself.
  await page.goto("/intro-python/readiness-check");
  await expect(page.getByTestId("account-name")).toContainText(CLASS.name);
  await teacherPage.getByTestId("mark-course-readiness-check").click();
  await expect(teacherPage.getByTestId("undo-course-readiness-check")).toBeVisible();
  for (const item of ["rc-part1-a", "rc-explain"]) {
    await expect(page.getByTestId(`item-status-${item}`)).toHaveAttribute("data-status", "done");
    await expect(page.getByTestId(`item-marked-${item}`)).toHaveText("Marked by your teacher");
  }
  await expectNothingOfHerOwn(page, uid);
  await teacherPage.context().close();
});

test("bulk marking marks everyone shown who doesn't have it yet, or only the ticked students", async ({ browser }) => {
  const at = "2026-12-01T09:00:00.000Z";
  const student = (uid: string, name: string, classroom: boolean, course?: object) => ({
    uid,
    displayName: name,
    email: school(uid),
    classroomId: classroom ? CLASS.id : "",
    classroomName: classroom ? CLASS.name : "",
    joinCode: classroom ? CLASS.code : "",
    lastActiveAt: at,
    ...(course ? { course: JSON.stringify(course) } : {}),
  });
  const item = "hello-world/before-the-first-spell";
  // Two to mark; one another teacher already marked; one who did it herself; one in no class.
  await seed("progress/s-ana", student("s-ana", "Ana Diaz", true));
  await seed("progress/s-bo", student("s-bo", "Bo Lin", true));
  await seed("progress/s-cy", student("s-cy", "Cy Park", true));
  await seed("progress/s-eve", student("s-eve", "Eve Moss", true, {
    ...COURSE,
    exercises: {
      [`${item}/what-an-error-looks-like`]: { passed: ["run"], done: true, hintsUsed: {}, failedRuns: 0 },
    },
  }));
  await seed("progress/s-dee", student("s-dee", "Dee Fox", false));
  const otherMark = { at, by: school("ms.ortiz"), byName: "Ms. Ortiz" };
  await seed("adjustments/s-cy", {
    uid: "s-cy",
    course: { [item]: otherMark },
    updatedAt: at,
    updatedBy: otherMark.by,
  });

  const page = await openTeacherView(browser);
  await page.getByLabel("Show class").selectOption(CLASS.id);
  await expect(page.getByTestId("teacher-table").locator("tbody > tr")).toHaveCount(4);
  const panel = page.getByTestId("bulk-mark");
  await panel.getByTestId("bulk-what").selectOption("course:hello-world");
  await panel.getByTestId("bulk-part").selectOption("before-the-first-spell");
  await expect(panel.getByTestId("bulk-who-shown")).toBeChecked();
  await expect(panel).toContainText("Everyone shown (4)");
  await panel.getByTestId("bulk-review").click();
  await expect(panel.getByTestId("bulk-summary")).toContainText(
    "complete for 2 students? 2 already have it and will be skipped.",
  );
  await panel.getByTestId("bulk-confirm").click();
  await expect(panel.getByTestId("bulk-status")).toHaveText("Marked for 2 students. 2 already had it.");

  const courseMarks = async (uid: string) =>
    ((await readDoc(`adjustments/${uid}`)) as { course?: Record<string, { by: string }> } | null)?.course ?? null;
  for (const uid of ["s-ana", "s-bo"]) expect((await courseMarks(uid))?.[item]?.by).toBe(teacher.email);
  expect((await courseMarks("s-cy"))?.[item]?.by).toBe(otherMark.by);
  expect(await readDoc("adjustments/s-eve")).toBeNull();
  expect(await readDoc("adjustments/s-dee")).toBeNull();

  // Ticked students only: Dee, in no class, gets the whole Emberkeep module.
  await page.getByLabel("Show class").selectOption("all");
  await expect(page.getByTestId("teacher-table").locator("tbody > tr")).toHaveCount(5);
  await page.getByTestId("pick-s-dee").check();
  await panel.getByTestId("bulk-what").selectOption(`campaign:${EMBERKEEP.id}`);
  await panel.getByTestId("bulk-who-ticked").check();
  await expect(panel).toContainText("Ticked students (1)");
  await panel.getByTestId("bulk-review").click();
  await panel.getByTestId("bulk-confirm").click();
  await expect(panel.getByTestId("bulk-status")).toHaveText("Marked for 1 student.");
  const dee = (await readDoc("adjustments/s-dee")) as { campaign?: Record<string, { by: string }> } | null;
  expect(Object.keys(dee?.campaign ?? {})).toEqual([EMBERKEEP.id]);
  expect((await readDoc("adjustments/s-ana")) as { campaign?: object }).not.toHaveProperty("campaign");
  await page.context().close();
});

test("hiding the tab sends the latest work at once, not at the next 40-second save", async ({ page }) => {
  const article = "hello-world/how-martu-teaches";
  await page.goto(`/intro-python/${article}`);
  const uid = await signIn(page, ben);
  // Joining is a write of its own, so the next timed save is 40 seconds away.
  await joinClass(page);
  const sync = page.getByTestId("account-bar").getByRole("status");
  await expect(sync).toHaveText("Your work saves to your class every 40 seconds.");
  await expect.poll(async () => (await progressOf(uid))?.classroomId).toBe(CLASS.id);

  await page.getByTestId("mark-read").click();
  await expect(page.getByTestId("article-read")).toBeVisible();
  expect(courseIn(await progressOf(uid))?.read?.[article]).toBeUndefined();

  await hideTab(page);
  await expect
    .poll(async () => courseIn(await progressOf(uid))?.read?.[article], { timeout: 10_000 })
    .toBe(true);
  await expect(sync).toHaveText(/^Saved to your class at /);
});

test("a teacher's lesson mark opens the campaign lesson for the student, and never becomes her own work", async ({
  page,
  browser,
}) => {
  const lessonKey = `${EMBERKEEP.id}/${FIRST_WORDS.id}`;
  const parts = FIRST_WORDS.beats.length;
  await page.goto(`/play/${EMBERKEEP.id}`);
  const uid = await signIn(page, ava);
  await joinClass(page);
  await expect(page.getByTestId("part-label")).toHaveText(`Part 1 of ${parts}`);
  await expect(page.getByTestId("forward")).toBeDisabled();
  await expect(page.getByTestId("teacher-marked")).toHaveCount(0);

  const teacherPage = await openTeacherView(browser);
  await openStudent(teacherPage, ava, uid);
  await openGroup(teacherPage, uid, "campaign", EMBERKEEP.id);
  await teacherPage.getByTestId(`mark-campaign-${lessonKey}`).click();
  await expect(teacherPage.getByTestId(`undo-campaign-${lessonKey}`)).toBeVisible();
  await expect(teacherPage.getByTestId(`mark-line-campaign-${lessonKey}`)).toContainText(
    "Work the student did after the mark opened the lesson stays.",
  );

  // Without a reload, the lesson opens up: every part can be reached.
  await expect(page.getByTestId("teacher-marked")).toHaveText(
    "Marked complete by your teacher. You can still do it for practice.",
  );
  await forwardToTheEnd(page, parts);

  // After a reload the mark still shows, and nothing the mark opened went into her save or her class copy.
  await page.reload();
  await expect(page.getByTestId("teacher-marked")).toBeVisible();
  await forwardToTheEnd(page, parts);
  await hideTab(page);
  const save = JSON.parse((await browserItem(page, `emberkeep-autosave:${EMBERKEEP.id}`)) ?? "null") as {
    beatId: string;
    frontierBeatId: string;
    completed: boolean;
    passed: string[];
  } | null;
  const start = FIRST_WORDS.beats[0].id;
  expect(save).toMatchObject({ beatId: start, frontierBeatId: start, completed: false, passed: [] });
  // A save sent by mistake would go out at once when the tab was hidden. Give it time to arrive.
  await page.waitForTimeout(2_000);
  expect((await progressOf(uid))?.campaign?.[EMBERKEEP.id]).toBeUndefined();

  // Undo: the lesson goes back to what she did herself.
  await showTab(page);
  await teacherPage.getByTestId(`undo-campaign-${lessonKey}`).click();
  await expect(page.getByTestId("teacher-marked")).toHaveCount(0);
  await expect(page.getByTestId("part-label")).toHaveText(`Part 1 of ${parts}`);
  await expect(page.getByTestId("forward")).toBeDisabled();
  await teacherPage.context().close();
});

test("a progress file adds its work to the account, and a download names the student", async ({ page }) => {
  await page.goto("/intro-python");
  const uid = await signIn(page, ava);
  await expect(page.getByTestId("progress-file")).toBeVisible();
  await page.getByTestId("progress-file").locator("summary").click();

  // Ben's file, on Ava's account: she is asked first.
  const file = {
    kind: "emberkeep-progress",
    version: 1,
    exportedAt: "2026-12-01T12:00:00.000Z",
    student: { name: ben.name, email: ben.email },
    course: COURSE,
    campaign: { [EMBERKEEP.id]: playSave(EMBERKEEP, 2, false) },
    extra: {},
  };
  const asked: string[] = [];
  page.once("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.accept();
  });
  await page.getByTestId("upload-progress-input").setInputFiles({
    name: "emberkeep-progress-ben-kim-2026-12-01.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(file)),
  });
  await expect.poll(async () => taskDone(await progressOf(uid))).toBe(true);
  expect(asked).toEqual([`This file is from ${ben.name}. Add it to your account anyway?`]);
  const doc = await progressOf(uid);
  expect(doc?.campaign?.[EMBERKEEP.id]).toMatchObject({ beatId: FIRST_WORDS.beats[2].id, status: "in_progress" });
  expect(Object.values(doc?.imports ?? {})).toEqual([
    expect.objectContaining({ source: "file", fileOwner: ben.email, tasksDone: 1, campaign: 1 }),
  ]);

  // Her own download says whose it is.
  await expect(page.getByTestId("account-name")).toContainText(ava.name);
  await page.getByTestId("progress-file").locator("summary").click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("download-progress").click()]);
  expect(download.suggestedFilename()).toMatch(/^emberkeep-progress-ava-reyes-\d{4}-\d{2}-\d{2}\.json$/);
  const saved = JSON.parse(readFileSync(await download.path(), "utf8")) as { student: unknown; course: typeof COURSE };
  expect(saved.student).toEqual({ name: ava.name, email: ava.email });
  expect(saved.course.exercises[TASK].done).toBe(true);
});

/** Presses Forward until the last part of the lesson, which only works when every part is open. */
async function forwardToTheEnd(page: Page, parts: number) {
  for (let part = 1; part < parts; part += 1) {
    await expect(page.getByTestId("forward")).toBeEnabled();
    await page.getByTestId("forward").click();
    await expect(page.getByTestId("part-label")).toHaveText(`Part ${part + 1} of ${parts}`);
  }
  await expect(page.getByTestId("forward")).toBeDisabled();
}
