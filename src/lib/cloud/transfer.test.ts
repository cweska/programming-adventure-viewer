import { describe, expect, it } from "vitest";
import { PROGRESS_KEY, emptyProgress, withExercise, withQuiz } from "../course/progress";
import { STUDENT_SEED_KEY } from "../course/student-seed";
import { saveFrom } from "../lesson/autosave";
import { emberkeepModule } from "../lesson/emberkeep";
import { campaignOutline } from "../lesson/modules";
import { createPartNavigation, goForward, recordPass } from "../lesson/navigation";
import { visibleLessons } from "../lesson/progression";
import { PASSED_PREFIX, PROMPTS_PREFIX, saveKey, type PlaySave } from "../lesson/save-format";
import {
  MAX_PROGRESS_FILE_BYTES,
  NOT_A_PROGRESS_FILE,
  exportProgress,
  mergeIntoBrowser,
  parseProgressFile,
  progressFileName,
  workFromKeys,
  type ProgressFile,
} from "./transfer";

/** A Storage backed by a Map. Writing the `full` key fails the way a full localStorage does. */
function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const store = {
    values,
    full: "",
    writes: [] as string[],
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem(key: string, value: string) {
      if (key === store.full) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      store.writes.push(key);
      values.set(key, value);
    },
    removeItem(key: string) {
      values.delete(key);
    },
  };
  return store;
}

const outline = campaignOutline();
const MODULE = emberkeepModule.id;
const lessons = visibleLessons(emberkeepModule);
const parts = lessons[0].beats;
const SAVE_KEY = saveKey(MODULE);
const PROMPTS_KEY = `${PROMPTS_PREFIX}${MODULE}`;
const PASSED_KEY = `${PASSED_PREFIX}${MODULE}`;

function saveAt(index: number, completed = false): PlaySave {
  let nav = createPartNavigation(parts);
  while (nav.index < index) nav = goForward(recordPass(nav, parts), parts);
  return saveFrom({ moduleId: MODULE, lesson: lessons[0], nav, completed, frontier: index, savedAt: "2026-12-01" });
}

const doneTask = withExercise("unit-1/hello/one", (previous) => ({ ...previous, done: true, passed: ["a"] }));
const otherTask = withExercise("unit-2/loops/two", (previous) => ({ ...previous, done: true, passed: ["b"] }));

function browser() {
  return memoryStorage({
    [PROGRESS_KEY]: JSON.stringify(doneTask(emptyProgress())),
    [STUDENT_SEED_KEY]: "abcd1234",
    "emberkeep-student": "{}",
    [SAVE_KEY]: JSON.stringify(saveAt(3)),
    [PROMPTS_KEY]: JSON.stringify({ talk: "hello" }),
    [PASSED_KEY]: JSON.stringify({ [parts[0].id]: "print('hi')\n" }),
    "emberkeep-cloud-owner": "uid-ava",
    "firebase:authUser:key:[DEFAULT]": "{}",
    "emberkeep-classroom-local": "{}",
  });
}

function fileWith(patch: Partial<ProgressFile> = {}): ProgressFile {
  return {
    kind: "emberkeep-progress",
    version: 1,
    exportedAt: "2026-12-02T10:41:00.000Z",
    student: null,
    course: emptyProgress(),
    campaign: {},
    extra: {},
    ...patch,
  };
}

describe("exportProgress", () => {
  it("writes the student's saved work and nothing else", () => {
    const now = new Date("2026-12-02T10:41:00.000Z");
    const text = exportProgress(browser(), { name: "Ava Reyes", email: "ava@school.org" }, now);
    const file = JSON.parse(text) as ProgressFile;
    expect(file).toEqual({
      kind: "emberkeep-progress",
      version: 1,
      exportedAt: now.toISOString(),
      student: { name: "Ava Reyes", email: "ava@school.org" },
      course: doneTask(emptyProgress()),
      campaign: { [MODULE]: saveAt(3) },
      extra: {
        [PROMPTS_KEY]: JSON.stringify({ talk: "hello" }),
        [PASSED_KEY]: JSON.stringify({ [parts[0].id]: "print('hi')\n" }),
      },
    });
  });

  it("reads back what it wrote", () => {
    const text = exportProgress(browser(), null);
    const parsed = parseProgressFile(text);
    expect(parsed.ok && parsed.file).toEqual(JSON.parse(text));
  });

  it("writes an empty file for a fresh or blocked browser", () => {
    const blocked = {
      length: 1,
      key: () => {
        throw new Error("blocked");
      },
      getItem: () => null,
    };
    for (const store of [memoryStorage(), blocked]) {
      const file = JSON.parse(exportProgress(store, null)) as ProgressFile;
      expect(file.course).toEqual(emptyProgress());
      expect(file.campaign).toEqual({});
      expect(file.extra).toEqual({});
    }
  });
});

describe("parseProgressFile", () => {
  it("turns away anything that isn't a progress file", () => {
    for (const text of [
      "",
      "not json",
      "[]",
      "null",
      '"text"',
      JSON.stringify({ kind: "something-else", version: 1 }),
    ]) {
      expect(parseProgressFile(text)).toEqual({ ok: false, error: NOT_A_PROGRESS_FILE });
    }
    expect(parseProgressFile(JSON.stringify({ kind: "emberkeep-progress", version: "1" }))).toEqual({
      ok: false,
      error: NOT_A_PROGRESS_FILE,
    });
  });

  it("explains a file from a newer version", () => {
    const parsed = parseProgressFile(JSON.stringify({ ...fileWith(), version: 2 }));
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.error).toMatch(/newer version/);
  });

  it("turns away a file that is too big", () => {
    const parsed = parseProgressFile(" ".repeat(MAX_PROGRESS_FILE_BYTES + 1));
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.error).toMatch(/too big/);
    // Counted in bytes, not letters.
    expect(parseProgressFile("é".repeat(MAX_PROGRESS_FILE_BYTES / 2 + 1)).ok).toBe(false);
  });

  it("keeps what is valid and leaves out the rest", () => {
    const raw = {
      ...fileWith(),
      exportedAt: 5,
      student: { name: " Ava ", email: " Ava@School.org " },
      course: {
        ...doneTask(emptyProgress()),
        unknown: true,
        exercises: { ...doneTask(emptyProgress()).exercises, bad: 3 },
      },
      campaign: {
        [MODULE]: saveAt(2),
        "friends-in-low-places": saveAt(2), // saved under the wrong module
        broken: { version: 1 },
      },
      extra: {
        [PROMPTS_KEY]: "{}",
        [PASSED_KEY]: 7,
        "intro-python:v1": "{}",
        "emberkeep-cloud-owner": "uid-mia",
        [PROMPTS_PREFIX]: "{}",
      },
    };
    const parsed = parseProgressFile(JSON.stringify(raw));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.file).toEqual({
      ...fileWith(),
      exportedAt: "",
      student: { name: "Ava", email: "ava@school.org" },
      course: doneTask(emptyProgress()),
      campaign: { [MODULE]: saveAt(2) },
      extra: { [PROMPTS_KEY]: "{}" },
    });
  });

  it("reads a file with no course, campaign or student", () => {
    const parsed = parseProgressFile(
      JSON.stringify({ kind: "emberkeep-progress", version: 1, student: { name: "Ava" } }),
    );
    expect(parsed.ok && parsed.file).toEqual({ ...fileWith(), exportedAt: "" });
  });
});

describe("workFromKeys", () => {
  it("reads saved work from raw browser keys", () => {
    const work = workFromKeys(Object.fromEntries(browser().values));
    expect(work.course).toEqual(doneTask(emptyProgress()));
    expect(work.campaign).toEqual({ [MODULE]: saveAt(3) });
    expect(Object.keys(work.extra).sort()).toEqual([PASSED_KEY, PROMPTS_KEY]);
  });
});

describe("mergeIntoBrowser", () => {
  it("fills an empty browser", () => {
    const store = memoryStorage();
    const file = fileWith({
      course: doneTask(emptyProgress()),
      campaign: { [MODULE]: saveAt(2) },
      extra: { [PROMPTS_KEY]: JSON.stringify({ talk: "hi" }) },
    });
    const result = mergeIntoBrowser(store, file, outline);
    expect(result).toEqual({
      course: doneTask(emptyProgress()),
      courseChanged: true,
      modules: [MODULE],
      extras: [PROMPTS_KEY],
    });
    expect(JSON.parse(store.getItem(PROGRESS_KEY) ?? "")).toEqual(doneTask(emptyProgress()));
    expect(JSON.parse(store.getItem(SAVE_KEY) ?? "")).toEqual(saveAt(2));
    expect(JSON.parse(store.getItem(PROMPTS_KEY) ?? "")).toEqual({ talk: "hi" });
  });

  it("merges the course, so no task done anywhere is lost", () => {
    const store = browser();
    const result = mergeIntoBrowser(
      store,
      fileWith({ course: withQuiz("unit-2/check", 80)(otherTask(emptyProgress())) }),
      outline,
    );
    const course = JSON.parse(store.getItem(PROGRESS_KEY) ?? "");
    expect(Object.keys(course.exercises).sort()).toEqual(["unit-1/hello/one", "unit-2/loops/two"]);
    expect(course.quizzes["unit-2/check"].best).toBe(80);
    expect(result?.course).toEqual(course);
    expect(result?.courseChanged).toBe(true);
  });

  it("replaces a module's save only with one further along", () => {
    for (const [index, completed, replaced] of [
      [1, false, false],
      [3, false, false],
      [3, true, true],
      [5, false, true],
    ] as const) {
      const store = browser();
      const result = mergeIntoBrowser(store, fileWith({ campaign: { [MODULE]: saveAt(index, completed) } }), outline);
      expect(result?.modules).toEqual(replaced ? [MODULE] : []);
      expect(JSON.parse(store.getItem(SAVE_KEY) ?? "")).toEqual(replaced ? saveAt(index, completed) : saveAt(3));
    }
  });

  it("replaces a save from only opening the module with one at the same place that holds work", () => {
    const opened = saveAt(0);
    const passed = { ...saveAt(0), passed: [parts[0].id], code: { [parts[0].id]: "print('mine')" } };
    const store = memoryStorage({ [SAVE_KEY]: JSON.stringify(opened) });
    expect(mergeIntoBrowser(store, fileWith({ campaign: { [MODULE]: passed } }), outline)?.modules).toEqual([MODULE]);
    expect(JSON.parse(store.getItem(SAVE_KEY) ?? "")).toEqual(passed);

    // Code typed in this browser at the same place stays.
    const typed = { ...saveAt(0), code: { [parts[0].id]: "print('this computer')" } };
    const own = memoryStorage({ [SAVE_KEY]: JSON.stringify(typed) });
    expect(mergeIntoBrowser(own, fileWith({ campaign: { [MODULE]: passed } }), outline)?.modules).toEqual([]);
    expect(JSON.parse(own.getItem(SAVE_KEY) ?? "")).toEqual(typed);
  });

  it("replaces a broken or unopenable save, but never adds one without work", () => {
    const broken = memoryStorage({ [SAVE_KEY]: "{broken" });
    expect(mergeIntoBrowser(broken, fileWith({ campaign: { [MODULE]: saveAt(2) } }), outline)?.modules).toEqual([
      MODULE,
    ]);
    const gone = memoryStorage({ [SAVE_KEY]: JSON.stringify({ ...saveAt(5), lessonId: "gone" }) });
    expect(mergeIntoBrowser(gone, fileWith({ campaign: { [MODULE]: saveAt(2) } }), outline)?.modules).toEqual([MODULE]);

    const empty = memoryStorage();
    const result = mergeIntoBrowser(
      empty,
      fileWith({
        campaign: {
          [MODULE]: saveAt(0),
          "training-grounds": { ...saveAt(2), moduleId: "training-grounds" },
        },
      }),
      outline,
    );
    expect(result).toEqual({ course: emptyProgress(), courseChanged: false, modules: [], extras: [] });
    expect(empty.values.size).toBe(0);
  });

  it("only fills gaps in remembered prompts and passing code", () => {
    const store = browser();
    const result = mergeIntoBrowser(
      store,
      fileWith({
        extra: {
          [PROMPTS_KEY]: JSON.stringify({ talk: "theirs", other: "new" }),
          [PASSED_KEY]: JSON.stringify({ [parts[0].id]: "theirs" }),
          [`${PASSED_PREFIX}friends-in-low-places`]: "{broken",
        },
      }),
      outline,
    );
    expect(result?.extras).toEqual([PROMPTS_KEY]);
    expect(JSON.parse(store.getItem(PROMPTS_KEY) ?? "")).toEqual({ talk: "hello", other: "new" });
    expect(JSON.parse(store.getItem(PASSED_KEY) ?? "")).toEqual({ [parts[0].id]: "print('hi')\n" });
    expect(store.getItem(`${PASSED_PREFIX}friends-in-low-places`)).toBeNull();
  });

  it("puts everything back when one write doesn't fit", () => {
    const store = browser();
    const before = new Map(store.values);
    store.full = PROMPTS_KEY;
    const file = fileWith({
      course: otherTask(emptyProgress()),
      campaign: { [MODULE]: saveAt(5) },
      extra: { [PROMPTS_KEY]: JSON.stringify({ other: "new" }) },
    });
    expect(mergeIntoBrowser(store, file, outline)).toBeNull();
    // The course and the save went in first, and were put back.
    expect(store.writes.slice(0, 2)).toEqual([PROGRESS_KEY, SAVE_KEY]);
    expect(store.values).toEqual(before);

    const fresh = memoryStorage();
    fresh.full = SAVE_KEY;
    expect(mergeIntoBrowser(fresh, file, outline)).toBeNull();
    expect(fresh.values.size).toBe(0);
  });

  it("does nothing when storage is blocked", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => undefined,
      removeItem: () => undefined,
    };
    expect(mergeIntoBrowser(blocked, fileWith({ course: doneTask(emptyProgress()) }), outline)).toBeNull();
  });
});

describe("progressFileName", () => {
  const day = new Date(2026, 11, 2, 10, 41);

  it("names the student and the day", () => {
    expect(progressFileName("Ava R", day)).toBe("emberkeep-progress-ava-r-2026-12-02.json");
    expect(progressFileName("  José O'Neil  ", day)).toBe("emberkeep-progress-jose-o-neil-2026-12-02.json");
  });

  it("says this-computer when nobody is signed in, or the name has nothing a file name can use", () => {
    expect(progressFileName(null, day)).toBe("emberkeep-progress-this-computer-2026-12-02.json");
    expect(progressFileName("", day)).toBe("emberkeep-progress-this-computer-2026-12-02.json");
    expect(progressFileName("小明", day)).toBe("emberkeep-progress-this-computer-2026-12-02.json");
  });

  it("keeps long names short", () => {
    const name = progressFileName("a".repeat(30) + " " + "b".repeat(30), new Date(2027, 0, 9));
    expect(name).toBe(`emberkeep-progress-${"a".repeat(30)}-${"b".repeat(9)}-2027-01-09.json`);
  });
});
