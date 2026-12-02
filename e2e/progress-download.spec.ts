/**
 * "Download a copy of my progress" on a site without class accounts (the live site today): the only account
 * control, and it saves everything this browser holds as a progress file.
 */
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { PROGRESS_KEY } from "./course";

const TASK = "hello-world/words-in-quotes/press-run";
const COURSE = {
  version: 1,
  exercises: { [TASK]: { code: 'print("Hello")', passed: ["run"], done: true, hintsUsed: {}, failedRuns: 0 } },
  quizzes: {},
  read: { "hello-world/how-martu-teaches": true },
  testedOut: {},
  settings: {},
};
const SAVE = {
  version: 1,
  moduleId: "emberkeep",
  lessonId: "first-words",
  beatId: "say-keeper",
  reachedBeatId: "say-keeper",
  frontierBeatId: "say-keeper",
  completed: false,
  passed: ["run-ember", "say-shut"],
  code: { "say-keeper": 'print("keeper")' },
  savedAt: "2026-12-01T10:00:00.000Z",
};

type ProgressFile = {
  kind: string;
  version: number;
  exportedAt: string;
  student: unknown;
  course: typeof COURSE;
  campaign: Record<string, typeof SAVE>;
  extra: Record<string, string>;
};

test("Download a copy of my progress saves this browser's work in a progress file", async ({ page }) => {
  await page.goto("/intro-python");
  await page.evaluate(
    ({ key, course, save }) => {
      window.localStorage.setItem(key, course);
      window.localStorage.setItem("emberkeep-autosave:emberkeep", save);
      window.localStorage.setItem("emberkeep-prompts:emberkeep", JSON.stringify({ "say-keeper": "a door" }));
      // Not a student's work: it stays out of the file.
      window.localStorage.setItem("emberkeep-classroom-local", "{}");
    },
    { key: PROGRESS_KEY, course: JSON.stringify(COURSE), save: JSON.stringify(SAVE) },
  );
  await page.reload();

  // Accounts are off: no sign-in, just the quiet download button.
  const button = page.getByTestId("download-progress");
  await expect(button).toHaveText("Download a copy of my progress");
  await expect(page.getByTestId("signin-google")).toHaveCount(0);

  const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
  expect(download.suggestedFilename()).toMatch(/^emberkeep-progress-this-computer-\d{4}-\d{2}-\d{2}\.json$/);
  const file = JSON.parse(readFileSync(await download.path(), "utf8")) as ProgressFile;
  expect(file).toMatchObject({ kind: "emberkeep-progress", version: 1, student: null });
  expect(Number.isNaN(Date.parse(file.exportedAt))).toBe(false);
  expect(file.course.exercises[TASK]).toMatchObject({ done: true, code: 'print("Hello")' });
  expect(file.course.read).toEqual(COURSE.read);
  expect(file.campaign).toEqual({ emberkeep: SAVE });
  expect(file.extra).toEqual({ "emberkeep-prompts:emberkeep": JSON.stringify({ "say-keeper": "a door" }) });
  await expect(page.getByTestId("account-bar")).toHaveCount(0);
});
