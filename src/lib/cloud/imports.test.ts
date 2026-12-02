import { describe, expect, it } from "vitest";
import { emptyProgress, withExercise, withQuiz, withRead } from "../course/progress";
import {
  MAX_IMPORTS,
  PENDING_IMPORT_KEY,
  forgetPendingImport,
  importAddsWork,
  importId,
  importLine,
  importLines,
  importRecord,
  importsAfter,
  importsToDrop,
  normalizeImports,
  readPendingImport,
  rememberPendingImport,
  type ImportRecord,
} from "./imports";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

const done = (key: string) => withExercise(key, (previous) => ({ ...previous, done: true }));
const at = (minute: number) => `2026-12-02T10:${String(minute).padStart(2, "0")}:00.000Z`;
const record = (minute: number, patch: Partial<ImportRecord> = {}): ImportRecord => ({
  at: at(minute),
  source: "this-computer",
  tasksDone: 1,
  quizzes: 0,
  campaign: 0,
  ...patch,
});

describe("import ids", () => {
  it("keeps only the digits of the time, so Firestore takes them as keys and they sort by time", () => {
    expect(importId("2026-12-02T10:41:07.123Z")).toBe("20261202104107123");
    expect(importId(at(9)) < importId(at(10))).toBe(true);
    expect(importId("")).toBe("0");
  });
});

describe("importRecord", () => {
  it("counts only what the import added over the class copy", () => {
    const before = done("u1/a/one")(withQuiz("u1/q", 50)(emptyProgress()));
    const after = done("u2/b/two")(done("u1/a/two")(withQuiz("u2/q", 100)(before)));
    expect(importRecord({ source: "set-aside", at: at(1), before, after, campaign: 2 })).toEqual({
      at: at(1),
      source: "set-aside",
      tasksDone: 2,
      quizzes: 1,
      campaign: 2,
    });
  });

  it("counts everything when the class had nothing, and pages only opened aren't tasks", () => {
    const after = withRead("u1/cheatsheet")(done("u1/a/one")(emptyProgress()));
    expect(importRecord({ source: "this-computer", at: at(1), before: null, after, campaign: 0 })).toMatchObject({
      tasksDone: 1,
      quizzes: 0,
      campaign: 0,
    });
  });

  it("names whose file it was only when there is a name", () => {
    const after = emptyProgress();
    const fileOwner = "ben@x.org";
    expect(importRecord({ source: "file", at: at(1), before: null, after, campaign: 0, fileOwner }).fileOwner).toBe(
      fileOwner,
    );
    expect("fileOwner" in importRecord({ source: "file", at: at(1), before: null, after, campaign: 0 })).toBe(false);
  });

  it("is only worth keeping when it added work the teacher sees counted", () => {
    expect(importAddsWork(record(1, { tasksDone: 0 }))).toBe(false);
    expect(importAddsWork(record(1, { tasksDone: 0, quizzes: 1 }))).toBe(true);
    expect(importAddsWork(record(1, { tasksDone: 0, campaign: 1 }))).toBe(true);
    expect(importAddsWork(record(1))).toBe(true);
  });
});

describe("keeping the newest records", () => {
  it("drops the oldest so the document keeps MAX_IMPORTS with the new one", () => {
    const existing = Object.fromEntries(
      Array.from({ length: MAX_IMPORTS }, (_, n) => [importId(at(n)), record(n)] as const),
    );
    const newId = importId(at(50));
    expect(importsToDrop(existing, newId)).toEqual([importId(at(0))]);
    const kept = importsAfter(existing, { id: newId, record: record(50) }, importsToDrop(existing, newId));
    expect(Object.keys(kept)).toHaveLength(MAX_IMPORTS);
    expect(kept[newId]).toEqual(record(50));
    expect(kept[importId(at(0))]).toBeUndefined();
  });

  it("drops nothing while there is room, and never drops the new record itself", () => {
    expect(importsToDrop(undefined, "1")).toEqual([]);
    expect(importsToDrop({ "1": record(1), "2": record(2) }, "2", 2)).toEqual([]);
    expect(importsToDrop({ "1": record(1), "2": record(2), "3": record(3) }, "4", 2)).toEqual(["2", "1"]);
  });
});

describe("normalizeImports", () => {
  it("keeps good records and leaves out broken ones", () => {
    expect(
      normalizeImports({
        a: record(1, { fileOwner: "ben@x.org", source: "file" }),
        b: { at: at(2), source: "somewhere", tasksDone: 1 },
        c: "not a record",
        d: { at: at(3), source: "set-aside", tasksDone: -4, quizzes: 2.7, campaign: "1" },
      }),
    ).toEqual({
      a: record(1, { fileOwner: "ben@x.org", source: "file" }),
      d: { at: at(3), source: "set-aside", tasksDone: 0, quizzes: 2, campaign: 0 },
    });
    expect(normalizeImports(null)).toEqual({});
    expect(normalizeImports([record(1)])).toEqual({});
  });
});

describe("what the teacher reads", () => {
  const when = (iso: string) => `T${iso.slice(11, 16)}`;

  it("says where the work came from and how much it added", () => {
    expect(importLine(record(41, { tasksDone: 12, quizzes: 3, campaign: 1 }), when)).toBe(
      "T10:41 · from this computer: 12 tasks, 3 quizzes, 1 adventure",
    );
    expect(importLine(record(1, { source: "set-aside", tasksDone: 1, quizzes: 1, campaign: 2 }), when)).toBe(
      "T10:01 · set aside on a shared computer: 1 task, 1 quiz, 2 adventures",
    );
    expect(importLine(record(2, { source: "file", fileOwner: "ben@x.org", tasksDone: 0 }), when)).toBe(
      "T10:02 · from a file (ben@x.org): 0 tasks, 0 quizzes, 0 adventures",
    );
    expect(importLine(record(3, { source: "file" }), when)).toContain("· from a file: ");
  });

  it("lists the newest first and skips broken records", () => {
    const lines = importLines({ [importId(at(1))]: record(1), [importId(at(5))]: record(5), junk: 4 }, when);
    expect(lines.map((line) => line.text.slice(0, 6))).toEqual(["T10:05", "T10:01"]);
    expect(importLines(undefined)).toEqual([]);
  });
});

describe("an import waiting over a reload", () => {
  it("is kept for its own student only, record and all", () => {
    const tab = memoryStorage();
    const pending = { uid: "ava", record: record(1, { source: "file", fileOwner: "ben@x.org" }) };
    expect(rememberPendingImport(tab, pending)).toBe(true);
    expect(readPendingImport(tab, "ava")).toEqual(pending);
    // Still there until the write that sends it works.
    expect(readPendingImport(tab, "ava")).not.toBeNull();
    forgetPendingImport(tab);
    expect(readPendingImport(tab, "ava")).toBeNull();
  });

  it("throws away one left for another account, or one that is broken", () => {
    const tab = memoryStorage();
    rememberPendingImport(tab, { uid: "ava", record: record(1, { source: "set-aside" }) });
    expect(readPendingImport(tab, "ben")).toBeNull();
    expect(tab.values.has(PENDING_IMPORT_KEY)).toBe(false);
    tab.setItem(PENDING_IMPORT_KEY, "{not json");
    expect(readPendingImport(tab, "ava")).toBeNull();
    expect(tab.values.has(PENDING_IMPORT_KEY)).toBe(false);
    // From before records were kept with it: only a source, no record.
    tab.setItem(PENDING_IMPORT_KEY, JSON.stringify({ uid: "ava", source: "file" }));
    expect(readPendingImport(tab, "ava")).toBeNull();
    expect(tab.values.has(PENDING_IMPORT_KEY)).toBe(false);
    expect(readPendingImport(null, "ava")).toBeNull();
    expect(rememberPendingImport(null, { uid: "ava", record: record(1) })).toBe(false);
  });
});
