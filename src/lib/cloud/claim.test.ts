import { describe, expect, it } from "vitest";
import { PROGRESS_KEY, emptyProgress, withExercise, withRead } from "../course/progress";
import { STUDENT_SEED_KEY } from "../course/student-seed";
import { saveFrom } from "../lesson/autosave";
import { emberkeepModule } from "../lesson/emberkeep";
import { campaignOutline } from "../lesson/modules";
import { createPartNavigation, goForward, recordPass } from "../lesson/navigation";
import { visibleLessons } from "../lesson/progression";
import type { CampaignModuleOutline } from "../lesson/position";
import { PASSED_PREFIX, PROMPTS_PREFIX, saveKey } from "../lesson/save-format";
import {
  MAX_SET_ASIDE,
  OWNER_KEY,
  SET_ASIDE_KEY,
  UNSENT_KEY,
  bundleFor,
  bundleIsNewer,
  bundleStore,
  campaignRowsAhead,
  campaignRowsToSend,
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
  workText,
  type SetAsideBundle,
} from "./claim";
import { unsentText } from "./owner";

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

  it("never pushes out the bundle of the student who is signing in", () => {
    const store = memoryStorage();
    for (let index = 0; index < MAX_SET_ASIDE; index += 1) {
      store.setItem(PROGRESS_KEY, JSON.stringify({ ...emptyProgress(), read: { [`u/${index}`]: true } }));
      expect(setAside(store, { ownerUid: `uid-${index}` })).toBe(true);
    }
    // uid-0 has the oldest bundle, and signs in while uid-ava's work is set aside.
    store.setItem(PROGRESS_KEY, courseWork);
    expect(setAside(store, { ownerUid: "uid-ava", keepFor: "uid-0" })).toBe(true);
    const owners = readBundles(store).map((bundle) => bundle.ownerUid);
    expect(owners).toHaveLength(MAX_SET_ASIDE);
    expect(owners[0]).toBe("uid-0");
    expect(owners).not.toContain("uid-1");
    expect(owners.at(-1)).toBe("uid-ava");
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

  it("lets the class copy's code win over a bundle's, and the bundle fill only what the class copy lacks", () => {
    const monday = withExercise("unit-1/hello/one", (previous) => ({ ...previous, code: "print('monday')" }));
    const tuesday = withExercise("unit-1/hello/one", (previous) => ({ ...previous, code: "print('tuesday')" }));
    const twoDone = withExercise("unit-1/hello/two", (previous) => ({ ...previous, done: true }));
    const store = memoryStorage({ [PROGRESS_KEY]: JSON.stringify(twoDone(monday(emptyProgress()))) });
    setAside(store, { ownerUid: "uid-ben" });
    const [{ id }] = readBundles(store);
    const classCourse = withExercise("unit-1/hello/one", (previous) => ({ ...previous, done: true }))(
      tuesday(emptyProgress()),
    );
    expect(takeBundle(store, id, outline, classCourse)?.courseChanged).toBe(true);
    const course = JSON.parse(store.getItem(PROGRESS_KEY) ?? "{}");
    expect(course.exercises["unit-1/hello/one"]).toMatchObject({ code: "print('tuesday')", done: true });
    expect(course.exercises["unit-1/hello/two"].done).toBe(true);
  });

  it("lets a bundle's code win when it was set aside after Sign out anyway and the class copy hasn't changed", () => {
    const v1 = withExercise("unit-1/hello/one", (previous) => ({ ...previous, code: "print('v1')" }));
    const v2 = withExercise("unit-1/hello/one", (previous) => ({ ...previous, code: "print('v2')" }));
    const classCourse = v1(emptyProgress());
    const atMonday = "2026-12-01T10:00:00.000Z";
    const leftHere = () => {
      const store = memoryStorage({
        [PROGRESS_KEY]: JSON.stringify(v2(emptyProgress())),
        // Ava's v2 didn't reach the class, which still had the copy from Monday, and she signed out anyway.
        [UNSENT_KEY]: unsentText("uid-ava", ["", atMonday]),
      });
      setAside(store, { ownerUid: "uid-ava" });
      return store;
    };

    const store = leftHere();
    const [bundle] = readBundles(store);
    expect(bundleIsNewer(bundle, atMonday)).toBe(true);
    takeBundle(store, bundle.id, outline, classCourse, atMonday);
    expect(JSON.parse(store.getItem(PROGRESS_KEY) ?? "{}").exercises["unit-1/hello/one"].code).toBe("print('v2')");
    expect(store.getItem(UNSENT_KEY)).toBeNull();

    // Saved to the class since (she worked somewhere else): the class copy's code wins again.
    const later = leftHere();
    const [after] = readBundles(later);
    expect(bundleIsNewer(after, "2026-12-03T10:00:00.000Z")).toBe(false);
    takeBundle(later, after.id, outline, classCourse, "2026-12-03T10:00:00.000Z");
    expect(JSON.parse(later.getItem(PROGRESS_KEY) ?? "{}").exercises["unit-1/hello/one"].code).toBe("print('v1')");
  });

  it("only trusts the note of the student the bundle belongs to", () => {
    const store = memoryStorage({ [PROGRESS_KEY]: courseWork, [UNSENT_KEY]: unsentText("uid-ava", [""]) });
    setAside(store, { declinedBy: ["uid-ben"] });
    expect(bundleIsNewer(readBundles(store)[0], "")).toBe(false);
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

/** A module with two lessons (none of the bundled modules has more than one yet). */
const twoHalls: CampaignModuleOutline = {
  id: "two-halls",
  title: "Two Halls",
  lessons: [
    { id: "gate", title: "The Gate", beats: ["g1", "g2"] },
    { id: "hall", title: "The Hall", beats: ["h1", "h2", "h3"] },
  ],
};

function hallSave(beatId: string, patch: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1,
    moduleId: twoHalls.id,
    lessonId: beatId.startsWith("g") ? "gate" : "hall",
    beatId,
    reachedBeatId: beatId,
    frontierBeatId: beatId,
    completed: false,
    passed: [],
    code: {},
    savedAt: "2026-12-01T10:00:00.000Z",
    ...patch,
  });
}

const units = [
  { id: "unit-1", order: 1, title: "Hello" },
  { id: "unit-2", order: 2, title: "Variables" },
];

describe("workText", () => {
  it("says what the course and each campaign module hold, and leaves out modules only opened", () => {
    const store = memoryStorage({
      [PROGRESS_KEY]: courseWork,
      [SAVE_KEY]: saveAt(3),
      [saveKey("leylines-awaken")]: JSON.stringify({ ...JSON.parse(saveAt(0)), moduleId: "leylines-awaken" }),
      [saveKey(twoHalls.id)]: hallSave("h2"),
    });
    const all = [...outline, twoHalls];
    expect(workText(readBrowserWork(store, all), all, units)).toBe(
      "Intro to Python: Unit 1, 1 task done; " +
        `Emberkeep: part 4 of ${parts.length}; Two Halls: lesson 2 of 2, part 2 of 3`,
    );
  });

  it("says when a module or a lesson is finished", () => {
    const store = memoryStorage({
      [saveKey(twoHalls.id)]: hallSave("g2", { completed: true }),
    });
    expect(workText(readBrowserWork(store, [twoHalls]), [twoHalls], units)).toBe("Two Halls: lesson 1 of 2 finished");
    store.setItem(saveKey(twoHalls.id), hallSave("h3", { completed: true }));
    expect(workText(readBrowserWork(store, [twoHalls]), [twoHalls], units)).toBe("Two Halls: finished");
    store.setItem(SAVE_KEY, JSON.stringify({ ...JSON.parse(saveAt(parts.length - 1)), completed: true }));
    expect(workText(readBrowserWork(store, outline), outline, units)).toBe("Emberkeep: finished");
  });

  it("still says something when nothing it knows how to name is there", () => {
    expect(workText(readBrowserWork(memoryStorage(), outline), outline, units)).toBe("some saved work");
  });
});

describe("campaignRowsAhead", () => {
  it("finds every module this browser got further in than the class", () => {
    const store = memoryStorage({
      [SAVE_KEY]: saveAt(3),
      [saveKey(twoHalls.id)]: hallSave("h1"),
    });
    const rows = campaignRowsAhead(store, [...outline, twoHalls], {
      [twoHalls.id]: { lessonId: "gate", beatId: "g2", status: "completed" },
    });
    expect(rows).toEqual({
      [emberkeepModule.id]: { lessonId: lessons[0].id, beatId: parts[3].id, status: "in_progress", latestCode: "" },
      [twoHalls.id]: { lessonId: "hall", beatId: "h1", status: "in_progress", latestCode: "" },
    });
  });

  it("leaves out saves at the start, saves level with or behind the class, and broken saves", () => {
    const store = memoryStorage({
      [SAVE_KEY]: saveAt(0),
      [saveKey(twoHalls.id)]: hallSave("h1"),
      [saveKey("leylines-awaken")]: "{broken",
    });
    const behind = campaignRowsAhead(store, [...outline, twoHalls], {
      [twoHalls.id]: { lessonId: "hall", beatId: "h2", status: "in_progress" },
    });
    expect(behind).toEqual({});
    store.setItem(saveKey(twoHalls.id), hallSave("h2", { code: { h2: "x = 1\n" } }));
    expect(campaignRowsAhead(store, [twoHalls], { [twoHalls.id]: { lessonId: "hall", beatId: "h2" } })).toEqual({});
  });

  it("sends the code typed at the part it reports", () => {
    const store = memoryStorage({ [saveKey(twoHalls.id)]: hallSave("h2", { code: { h2: "x = 1\n", h1: "y" } }) });
    expect(campaignRowsAhead(store, [twoHalls], undefined)[twoHalls.id]?.latestCode).toBe("x = 1\n");
  });

  it("finds nothing when storage is blocked", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
    };
    expect(campaignRowsAhead(blocked, outline, undefined)).toEqual({});
  });
});

describe("campaignRowsToSend", () => {
  const classRow = (beatId: string, latestCode: string, updatedAt: string) => ({
    lessonId: "hall",
    beatId,
    status: "in_progress" as const,
    latestCode,
    updatedAt,
  });

  it("sends a place further along, as campaignRowsAhead does", () => {
    const store = memoryStorage({ [saveKey(twoHalls.id)]: hallSave("h3") });
    expect(campaignRowsToSend(store, [twoHalls], { [twoHalls.id]: classRow("h2", "", "2026-12-01T09:00:00.000Z") }))
      .toEqual({ [twoHalls.id]: { lessonId: "hall", beatId: "h3", status: "in_progress", latestCode: "" } });
  });

  it("sends code typed at the class's place after the class's row was saved (its save didn't get through)", () => {
    const store = memoryStorage({
      [saveKey(twoHalls.id)]: hallSave("h2", { code: { h2: "new()" }, savedAt: "2026-12-02T10:05:00.000Z" }),
    });
    const rows = campaignRowsToSend(store, [twoHalls], {
      [twoHalls.id]: classRow("h2", "old()", "2026-12-01T10:00:00.000Z"),
    });
    expect(rows[twoHalls.id]).toEqual({ lessonId: "hall", beatId: "h2", status: "in_progress", latestCode: "new()" });
  });

  it("leaves out code the class has, code older than the class's row, and places behind the class", () => {
    const store = memoryStorage({
      [saveKey(twoHalls.id)]: hallSave("h2", { code: { h2: "mine()" }, savedAt: "2026-12-01T10:00:00.000Z" }),
    });
    const known = (row: ReturnType<typeof classRow>) => campaignRowsToSend(store, [twoHalls], { [twoHalls.id]: row });
    expect(known(classRow("h2", "mine()", "2026-12-01T09:00:00.000Z"))).toEqual({});
    // Typed somewhere else later: the class's code is the newer one.
    expect(known(classRow("h2", "elsewhere()", "2026-12-01T11:00:00.000Z"))).toEqual({});
    expect(known(classRow("h3", "", "2026-12-01T09:00:00.000Z"))).toEqual({});
    // Nothing typed at that part here: the class's code from somewhere else stays.
    const untyped = memoryStorage({ [saveKey(twoHalls.id)]: hallSave("h2", { savedAt: "2026-12-02T10:00:00.000Z" }) });
    const rows = campaignRowsToSend(untyped, [twoHalls], {
      [twoHalls.id]: classRow("h2", "elsewhere()", "2026-12-01T11:00:00.000Z"),
    });
    expect(rows).toEqual({});
  });

  it("sends code typed at the first part when the class has nothing, but not a save that was only opened", () => {
    const typed = memoryStorage({ [saveKey(twoHalls.id)]: hallSave("g1", { code: { g1: "print(1)" } }) });
    expect(campaignRowsToSend(typed, [twoHalls], undefined)[twoHalls.id]?.latestCode).toBe("print(1)");
    const opened = memoryStorage({ [SAVE_KEY]: saveAt(0) });
    expect(campaignRowsToSend(opened, outline, undefined)).toEqual({});
  });
});
