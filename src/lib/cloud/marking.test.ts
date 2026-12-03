import { describe, expect, it } from "vitest";
import type { AdjustmentsDoc } from "./client";
import {
  adjustmentsByUid,
  entriesWritten,
  inBatches,
  loadTickets,
  markFailureText,
  markWrites,
  teacherMark,
  withMarks,
  withoutMarks,
  type MarkEntry,
} from "./marking";

const at = "2026-12-02T15:00:00.000Z";
const mark = { at, by: "carter.weska@school.org", byName: "Mr. Weska" };

describe("loadTickets", () => {
  it("lets only the newest load's answer through, whichever answer comes back first", () => {
    const start = loadTickets();
    const everyone = start();
    const tech3 = start();
    expect(everyone()).toBe(false);
    expect(tech3()).toBe(true);
    const again = start();
    expect(tech3()).toBe(false);
    expect(again()).toBe(true);
    // Each page has its own count.
    expect(loadTickets()()()).toBe(true);
    expect(again()).toBe(true);
  });
});

describe("teacherMark", () => {
  it("is made by the teacher's lower-case email, with their name when it says more", () => {
    expect(teacherMark({ email: " Carter.Weska@School.org ", displayName: " Mr. Weska " }, at)).toEqual(mark);
    expect(teacherMark({ email: "carter.weska@school.org" }, at)).toEqual({ at, by: "carter.weska@school.org" });
    expect(teacherMark({ email: "t@school.org", displayName: "t@school.org" }, at)).toEqual({ at, by: "t@school.org" });
    expect(teacherMark({ email: "t@school.org", displayName: "x".repeat(300) }, at).byName).toHaveLength(100);
  });
});

describe("markWrites", () => {
  it("puts each student's marks in one write, course and campaign apart", () => {
    const entries: MarkEntry[] = [
      { uid: "ava", area: "course", key: "hello-world/print" },
      { uid: "ben", area: "campaign", key: "emberkeep/l1" },
      { uid: "ava", area: "course", key: "hello-world/print/a" },
      { uid: "ava", area: "campaign", key: "emberkeep" },
    ];
    expect(markWrites(entries, mark)).toEqual([
      {
        uid: "ava",
        course: { "hello-world/print": mark, "hello-world/print/a": mark },
        campaign: { emberkeep: mark },
      },
      { uid: "ben", campaign: { "emberkeep/l1": mark } },
    ]);
    expect(markWrites([], mark)).toEqual([]);
  });
});

describe("entriesWritten", () => {
  it("names the entries of the students whose writes went through, in the order they were sent", () => {
    const entries: MarkEntry[] = [
      { uid: "ava", area: "course", key: "a" },
      { uid: "ben", area: "course", key: "a" },
      { uid: "ava", area: "course", key: "b" },
      { uid: "cal", area: "course", key: "a" },
    ];
    expect(entriesWritten(entries, 2)).toEqual([entries[0], entries[1], entries[2]]);
    expect(entriesWritten(entries, 0)).toEqual([]);
    expect(entriesWritten(entries, 9)).toEqual(entries);
  });
});

describe("inBatches", () => {
  it("cuts a list into runs no longer than the batch size", () => {
    const list = Array.from({ length: 45 }, (_, index) => index);
    expect(inBatches(list, 20).map((batch) => batch.length)).toEqual([20, 20, 5]);
    expect(inBatches(list, 20).flat()).toEqual(list);
    expect(inBatches([], 20)).toEqual([]);
    expect(inBatches([1, 2], 0)).toEqual([[1], [2]]);
  });
});

describe("the Teacher view's copy of the marks", () => {
  const before: Record<string, AdjustmentsDoc> = adjustmentsByUid([
    {
      uid: "ava",
      course: { hello: { at: "2026-11-01T10:00:00.000Z", by: "ms.ortiz@school.org" } },
      updatedAt: "2026-11-01T10:00:00.000Z",
      updatedBy: "ms.ortiz@school.org",
    },
  ]);

  it("adds marks next to the ones a student has, and makes a document for a student with none", () => {
    const entries: MarkEntry[] = [
      { uid: "ava", area: "course", key: "hello/print" },
      { uid: "ben", area: "campaign", key: "emberkeep" },
    ];
    const after = withMarks(before, entries, mark);
    expect(after.ava.course).toEqual({ ...before.ava.course, "hello/print": mark });
    expect(after.ava).toMatchObject({ updatedAt: at, updatedBy: mark.by });
    expect(after.ben).toEqual({ uid: "ben", campaign: { emberkeep: mark }, updatedAt: at, updatedBy: mark.by });
    // The old copy is left as it was (React state).
    expect(before.ava.course).not.toHaveProperty("hello/print");
    expect(before).not.toHaveProperty("ben");
  });

  it("takes marks away, and with a time only the marks made then", () => {
    const after = withMarks(before, [{ uid: "ava", area: "course", key: "hello/print" }], mark);
    const both: MarkEntry[] = [
      { uid: "ava", area: "course", key: "hello" },
      { uid: "ava", area: "course", key: "hello/print" },
    ];
    expect(withoutMarks(after, both, at).ava.course).toEqual(before.ava.course);
    expect(withoutMarks(after, both).ava.course).toEqual({});
    // Nothing to take away: no document, no such mark.
    expect(withoutMarks(after, [{ uid: "zed", area: "course", key: "hello" }])).toEqual(after);
    expect(withoutMarks(after, [{ uid: "ava", area: "campaign", key: "emberkeep" }])).toEqual(after);
  });
});

describe("markFailureText", () => {
  const refused = { code: "permission-denied" };

  it("points at the admins list and the rules when they said no", () => {
    expect(markFailureText(refused, { kind: "mark" })).toBe(
      "That mark didn't save. This account isn't allowed to save marks. Check that it is in the admins list and " +
        "that the rules are deployed (docs/firebase-setup.md, step 6), then try again.",
    );
    expect(markFailureText({ code: "unauthenticated" }, { kind: "undo" })).toMatch(/^Undo didn't save\. This account/);
  });

  it("says to try again for anything else", () => {
    expect(markFailureText(new Error("boom"), { kind: "mark" })).toBe("That mark didn't save. Wait a moment, then try again.");
    expect(markFailureText(undefined, { kind: "undo" })).toBe("Undo didn't save. Wait a moment, then try again.");
  });

  it("says how far a bulk mark got, and that pressing again marks the rest", () => {
    expect(markFailureText(new Error("boom"), { kind: "bulk", written: 0, total: 45 })).toBe(
      "The marks didn't save. Wait a moment, then try again.",
    );
    expect(markFailureText(new Error("boom"), { kind: "bulk", written: 20, total: 45 })).toBe(
      "Marked for 20 of 45 students, then it stopped. Wait a moment, then press Mark complete… again for the rest.",
    );
    expect(markFailureText(refused, { kind: "bulk", written: 20, total: 45 })).toMatch(
      /^Marked for 20 of 45 students, then it stopped\. This account .* then press Mark complete… again for the rest\.$/,
    );
  });
});
