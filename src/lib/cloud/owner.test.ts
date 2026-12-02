import { describe, expect, it } from "vitest";
import { OWNER_KEY, RELOAD_TABS_KEY, isReloadSignal, isStudentKey, pageOutOfDate, tellOtherTabsToReload } from "./owner";

describe("pageOutOfDate", () => {
  it("is true only when another tab moved the saves away from the owner this page started with", () => {
    expect(pageOutOfDate("uid-ava", "uid-ava")).toBe(false);
    expect(pageOutOfDate("uid-ava", "uid-ben")).toBe(true);
    // Cleared by another tab (signed out there).
    expect(pageOutOfDate("uid-ava", null)).toBe(true);
    // A page that started with nobody's work shares what another tab claimed.
    expect(pageOutOfDate(null, "uid-ben")).toBe(false);
    expect(pageOutOfDate(null, null)).toBe(false);
  });
});

describe("tellOtherTabsToReload", () => {
  it("sends one storage event and leaves nothing behind", () => {
    const values = new Map<string, string>();
    const events: { key: string; newValue: string | null }[] = [];
    const store = {
      setItem: (key: string, value: string) => {
        values.set(key, value);
        events.push({ key, newValue: value });
      },
      removeItem: (key: string) => {
        values.delete(key);
        events.push({ key, newValue: null });
      },
    };
    tellOtherTabsToReload(store, 1764672000000);
    expect(values.size).toBe(0);
    expect(events.map(isReloadSignal)).toEqual([true, false]);
    expect(isReloadSignal({ key: OWNER_KEY, newValue: "uid-ben" })).toBe(false);
  });

  it("does nothing when storage is blocked", () => {
    const blocked = {
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => undefined,
    };
    expect(() => tellOtherTabsToReload(blocked)).not.toThrow();
  });

  it("is never cleared or set aside as a student's work", () => {
    expect(isStudentKey(RELOAD_TABS_KEY)).toBe(false);
    expect(isStudentKey(OWNER_KEY)).toBe(false);
  });
});
