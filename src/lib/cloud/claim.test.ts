import { describe, expect, it } from "vitest";
import { PROGRESS_KEY, emptyProgress, withExercise, withRead } from "../course/progress";
import { STUDENT_SEED_KEY } from "../course/student-seed";
import { saveFrom } from "../lesson/autosave";
import { emberkeepModule } from "../lesson/emberkeep";
import { campaignOutline } from "../lesson/modules";
import { createPartNavigation, goForward, recordPass } from "../lesson/navigation";
import { visibleLessons } from "../lesson/progression";
import { PASSED_PREFIX, PROMPTS_PREFIX, saveKey } from "../lesson/save-format";
import {
  MAX_SET_ASIDE,
  OWNER_KEY,
  SET_ASIDE_KEY,
  bundleFor,
  bundleStore,
  clearOwner,
  clearStudentStorage,
  declineBundle,
  decideClaim,
  isStudentKey,
  readBrowserWork,
  readBundles,
  readOwner,
  removeBundle,
  setAside,
  setOwner,
  takeBundle,
  type SetAsideBundle,
} from "./claim";

/** A Storage backed by a Map. `full` makes every write fail the way a full localStorage does. */
function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const store = {
    values,
    full: false,
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem(key: string, value: string) {
      if (store.full) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      values.set(key, value);
    },
    removeItem(key: string) {
      values.delete(key);
    },
    clear() {
      values.clear();
    },
  };
  return store;
}

const outline = campaignOutline();
const lessons = visibleLessons(emberkeepModule);
const parts = lessons[0].beats;
const SAVE_KEY = saveKey(emberkeepModule.id);

function saveAt(index: number): string {
  let nav = createPartNavigation(parts);
  while (nav.index < index) nav = goForward(recordPass(nav, parts), parts);
  return JSON.stringify(
    saveFrom({ moduleId: emberkeepModule.id, lesson: lessons[0], nav, completed: false, frontier: index }),
  );
}

const courseWork = JSON.stringify(
  withExercise("unit-1/hello/one", (previous) => ({ ...previous, done: true, passed: ["a"] }))(emptyProgress()),
);
const courseOpened = JSON.stringify(withRead("unit-1/cheatsheet")(emptyProgress()));

/** One student's saves, plus things that aren't any student's. */
function sharedComputer() {
  return memoryStorage({
    [PROGRESS_KEY]: courseWork,
    [STUDENT_SEED_KEY]: "abcd1234",
    "emberkeep-student": JSON.stringify({ displayName: "Ava", joinCode: "ABC123" }),
    [SAVE_KEY]: saveAt(3),
    [`${PROMPTS_PREFIX}${emberkeepModule.id}`]: JSON.stringify({ talk: "hello" }),
    [`${PASSED_PREFIX}${emberkeepModule.id}`]: JSON.stringify({ [parts[0].id]: "print('hi')\n" }),
    [OWNER_KEY]: "uid-ava",
    "firebase:authUser:key:[DEFAULT]": "{}",
    "emberkeep-classroom-local": "{}",
    "emberkeep-preview": "draft",
  });
}

const NOT_STUDENT = [OWNER_KEY, "firebase:authUser:key:[DEFAULT]", "emberkeep-classroom-local", "emberkeep-preview"];

describe("student keys", () => {
  it("knows which keys belong to one student", () => {
    for (const key of [PROGRESS_KEY, STUDENT_SEED_KEY, "emberkeep-student", SAVE_KEY])
      expect(isStudentKey(key)).toBe(true);
    expect(isStudentKey(`${PROMPTS_PREFIX}x`)).toBe(true);
    expect(isStudentKey(`${PASSED_PREFIX}x`)).toBe(true);
    for (const key of [...NOT_STUDENT, SET_ASIDE_KEY]) expect(isStudentKey(key)).toBe(false);
  });

  it("clears one student's saves and nothing else", () => {
    const store = sharedComputer();
    store.setItem(SET_ASIDE_KEY, "[]");
    clearStudentStorage(store);
    expect([...store.values.keys()].sort()).toEqual([...NOT_STUDENT, SET_ASIDE_KEY].sort());
  });
});

describe("owner", () => {
  it("reads, sets and clears who the saved work belongs to", () => {
    const store = memoryStorage();
    expect(readOwner(store)).toBeNull();
    expect(setOwner(store, "uid-ben")).toBe(true);
    expect(readOwner(store)).toBe("uid-ben");
    expect(clearOwner(store)).toBe(true);
    expect(readOwner(store)).toBeNull();
  });

  it("says so when storage is blocked", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readOwner(blocked)).toBeNull();
    expect(setOwner(blocked, "uid-ben")).toBe(false);
  });
});

describe("decideClaim", () => {
  it("keeps, switches, asks or adopts", () => {
    expect(decideClaim({ owner: "uid-ava", uid: "uid-ava", hasWork: true })).toBe("same");
    expect(decideClaim({ owner: "uid-ava", uid: "uid-ben", hasWork: true })).toBe("switch");
    expect(decideClaim({ owner: "uid-ava", uid: "uid-ben", hasWork: false })).toBe("switch");
    expect(decideClaim({ owner: null, uid: "uid-ben", hasWork: true })).toBe("ask-local");
    expect(decideClaim({ owner: null, uid: "uid-ben", hasWork: false })).toBe("adopt");
  });
});

describe("readBrowserWork", () => {
  it("finds nothing in a fresh browser", () => {
    const work = readBrowserWork(memoryStorage(), outline);
    expect(work).toEqual({ hasWork: false, course: emptyProgress(), saves: {} });
  });

  it("doesn't count pages and modules that were only opened", () => {
    const work = readBrowserWork(memoryStorage({ [PROGRESS_KEY]: courseOpened, [SAVE_KEY]: saveAt(0) }), outline);
    expect(work.hasWork).toBe(false);
    expect(Object.keys(work.saves)).toEqual([emberkeepModule.id]);
    expect(work.course.read).toEqual({ "unit-1/cheatsheet": true });
  });

  it("counts course work and campaign work", () => {
    expect(readBrowserWork(memoryStorage({ [PROGRESS_KEY]: courseWork }), outline).hasWork).toBe(true);
    const campaign = readBrowserWork(memoryStorage({ [SAVE_KEY]: saveAt(2) }), outline);
    expect(campaign.hasWork).toBe(true);
    expect(campaign.saves[emberkeepModule.id].frontierBeatId).toBe(parts[2].id);
  });

  it("skips broken saves and modules students can't open", () => {
    // Training Grounds has no published lesson, so it isn't in the outline.
    const practice = JSON.stringify({ ...JSON.parse(saveAt(2)), moduleId: "training-grounds" });
    const work = readBrowserWork(
      memoryStorage({ [SAVE_KEY]: "{broken", [saveKey("training-grounds")]: practice }),
      outline,
    );
    expect(work).toEqual({ hasWork: false, course: emptyProgress(), saves: {} });
  });
});

describe("setting work aside", () => {
  it("moves one student's saves into a bundle and clears them", () => {
    const store = sharedComputer();
    const before = new Map(store.values);
    const now = new Date("2026-12-02T10:41:00.000Z");
    expect(setAside(store, { ownerUid: "uid-ava", now })).toBe(true);
    const [bundle] = readBundles(store);
    expect(bundle.ownerUid).toBe("uid-ava");
    expect(bundle.savedAt).toBe(now.toISOString());
    expect(bundle.declinedBy).toEqual([]);
    expect(Object.keys(bundle.keys).sort()).toEqual(
      [PROGRESS_KEY, "emberkeep-student", SAVE_KEY, `${PROMPTS_PREFIX}emberkeep`, `${PASSED_PREFIX}emberkeep`].sort(),
    );
    for (const [key, value] of Object.entries(bundle.keys)) expect(value).toBe(before.get(key));
    // The seed isn't kept, and everything that isn't a student's stays where it was.
    expect([...store.values.keys()].sort()).toEqual([...NOT_STUDENT, SET_ASIDE_KEY].sort());
  });

  it("remembers who said it isn't theirs", () => {
    const store = sharedComputer();
    store.removeItem(OWNER_KEY);
    expect(setAside(store, { declinedBy: ["uid-ben", "uid-ben"] })).toBe(true);
    const [bundle] = readBundles(store);
    expect(bundle.ownerUid).toBeUndefined();
    expect(bundle.declinedBy).toEqual(["uid-ben"]);
  });

  it("keeps the newest bundles when there are too many", () => {
    const store = memoryStorage();
    for (let index = 0; index < MAX_SET_ASIDE + 2; index += 1) {
      store.setItem(PROGRESS_KEY, JSON.stringify({ ...emptyProgress(), read: { [`u/${index}`]: true } }));
      expect(setAside(store, { ownerUid: `uid-${index}` })).toBe(true);
    }
    const bundles = readBundles(store);
    expect(bundles).toHaveLength(MAX_SET_ASIDE);
    expect(bundles.map((bundle) => bundle.ownerUid)).toEqual(
      Array.from({ length: MAX_SET_ASIDE }, (_, index) => `uid-${index + 2}`),
    );
    expect(new Set(bundles.map((bundle) => bundle.id)).size).toBe(MAX_SET_ASIDE);
  });

  it("makes no bundle when there is nothing to keep", () => {
    const store = memoryStorage({ [STUDENT_SEED_KEY]: "abcd1234", [OWNER_KEY]: "uid-ava" });
    expect(setAside(store, { ownerUid: "uid-ava" })).toBe(true);
    expect(store.getItem(SET_ASIDE_KEY)).toBeNull();
    expect(store.getItem(STUDENT_SEED_KEY)).toBeNull();
  });

  it("leaves everything where it was when storage is full", () => {
    const store = sharedComputer();
    const before = new Map(store.values);
    store.full = true;
    expect(setAside(store, { ownerUid: "uid-ava" })).toBe(false);
    expect(store.values).toEqual(before);
  });
});

describe("bundles", () => {
  const bundle = (id: string, extra: Partial<SetAsideBundle> = {}): SetAsideBundle => ({
    id,
    savedAt: "2026-12-01T00:00:00.000Z",
    declinedBy: [],
    keys: {},
    ...extra,
  });

  it("offers a student their own bundle first, then one nobody owns that they haven't said no to", () => {
    const bundles = [
      bundle("mia", { ownerUid: "uid-mia" }),
      bundle("declined", { declinedBy: ["uid-ben"] }),
      bundle("open"),
      bundle("ben", { ownerUid: "uid-ben" }),
    ];
    expect(bundleFor("uid-ben", bundles)).toEqual({ bundle: bundles[3], owned: true });
    expect(bundleFor("uid-cal", bundles)).toEqual({ bundle: bundles[1], owned: false });
    expect(bundleFor("uid-ben", bundles.slice(0, 3))).toEqual({ bundle: bundles[2], owned: false });
    // Someone else's bundle is never offered.
    expect(bundleFor("uid-ben", bundles.slice(0, 2))).toBeNull();
    expect(bundleFor("uid-ben", [])).toBeNull();
  });

  it("reads past broken bundles", () => {
    const good = bundle("good");
    const store = memoryStorage({
      [SET_ASIDE_KEY]: JSON.stringify([{ id: 4 }, null, good, { ...good, keys: { a: 1 } }]),
    });
    expect(readBundles(store)).toEqual([good]);
    expect(readBundles(memoryStorage({ [SET_ASIDE_KEY]: "{broken" }))).toEqual([]);
    expect(readBundles(memoryStorage({ [SET_ASIDE_KEY]: "{}" }))).toEqual([]);
  });

  it("remembers a no once, and removes bundles", () => {
    const store = memoryStorage({ [SET_ASIDE_KEY]: JSON.stringify([bundle("a"), bundle("b")]) });
    expect(declineBundle(store, "a", "uid-ben")).toBe(true);
    expect(declineBundle(store, "a", "uid-ben")).toBe(true);
    expect(readBundles(store)[0].declinedBy).toEqual(["uid-ben"]);
    expect(declineBundle(store, "missing", "uid-ben")).toBe(false);
    expect(removeBundle(store, "a")).toBe(true);
    expect(readBundles(store).map((item) => item.id)).toEqual(["b"]);
    expect(removeBundle(store, "b")).toBe(true);
    expect(store.getItem(SET_ASIDE_KEY)).toBeNull();
  });

  it("reads a bundle's work like a browser's", () => {
    const store = sharedComputer();
    setAside(store, { declinedBy: ["uid-ben"] });
    const work = readBrowserWork(bundleStore(readBundles(store)[0]), outline);
    expect(work.hasWork).toBe(true);
    expect(work.saves[emberkeepModule.id].frontierBeatId).toBe(parts[3].id);
    expect(bundleStore(readBundles(store)[0]).getItem("toString")).toBeNull();
  });

  it("brings a bundle's work back into the browser, then removes it", () => {
    const store = sharedComputer();
    setAside(store, { ownerUid: "uid-ava" });
    // Ava started over after her work was set aside: the course is merged, the save further along wins.
    store.setItem(SAVE_KEY, saveAt(1));
    const [{ id }] = readBundles(store);
    const result = takeBundle(store, id, outline);
    expect(result?.courseChanged).toBe(true);
    expect(result?.modules).toEqual([emberkeepModule.id]);
    expect(result?.extras.sort()).toEqual([`${PASSED_PREFIX}emberkeep`, `${PROMPTS_PREFIX}emberkeep`]);
    expect(JSON.parse(store.getItem(SAVE_KEY) ?? "{}").frontierBeatId).toBe(parts[3].id);
    expect(JSON.parse(store.getItem(PROGRESS_KEY) ?? "{}").exercises["unit-1/hello/one"].done).toBe(true);
    expect(store.getItem(SET_ASIDE_KEY)).toBeNull();
    expect(takeBundle(store, id, outline)).toBeNull();
  });

  it("keeps the bundle when its work doesn't fit", () => {
    const store = sharedComputer();
    setAside(store, { ownerUid: "uid-ava" });
    const [{ id }] = readBundles(store);
    store.full = true;
    expect(takeBundle(store, id, outline)).toBeNull();
    expect(readBundles(store).map((item) => item.id)).toEqual([id]);
    expect(store.getItem(PROGRESS_KEY)).toBeNull();
  });
});
