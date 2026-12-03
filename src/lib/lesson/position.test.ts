import { describe, expect, it } from "vitest";
import { restoreSave, saveFrom } from "./autosave";
import { emberkeepModule } from "./emberkeep";
import { makeValidModule } from "./fixtures";
import { campaignOutline, studentModules } from "./modules";
import {
  completeNavigation,
  createPartNavigation,
  earnedNavigation,
  earnedParts,
  goBack,
  goForward,
  recordPass,
  setPartCode,
  type PartNavigation,
} from "./navigation";
import {
  classPlaceWins,
  floorMove,
  isAhead,
  markedLessons,
  markTakenBack,
  outlineLessons,
  positionFromSave,
  saveHasWork,
  shouldReport,
  startOf,
  teacherFloor,
  withTeacherFloor,
  type CampaignPosition,
  type LessonOutline,
} from "./position";
import { visibleLessons } from "./progression";
import type { PlaySave } from "./save-format";
import type { Lesson, Module } from "./schema";

const lessons = visibleLessons(emberkeepModule);
const lesson = lessons[0];
const parts = lesson.beats;

/** How the Player found its place before position.ts: the open part or the frontier, whichever is later. */
function playerPlace(nav: PartNavigation, frontier: number, current: Lesson, completed: boolean) {
  const index = Math.min(Math.max(nav.index, frontier), current.beats.length - 1);
  return { lessonId: current.id, beatId: current.beats[index].id, status: completed ? "completed" : "in_progress" };
}

/** The Player's way through a stored save: restore it, then find the place on screen. */
function placeAfterRestore(save: PlaySave, visible: Lesson[]) {
  const restored = restoreSave(save, visible);
  if (!restored) return null;
  return playerPlace(restored.nav, restored.frontier, visible[restored.lessonIndex], restored.completed);
}

function place(position: CampaignPosition | null) {
  return position && { lessonId: position.lessonId, beatId: position.beatId, status: position.status };
}

function save(nav: PartNavigation, frontier: number, completed = false, current: Lesson = lesson): PlaySave {
  return saveFrom({ moduleId: emberkeepModule.id, lesson: current, nav, completed, frontier });
}

function passTo(index: number): PartNavigation {
  let nav = createPartNavigation(parts);
  while (nav.index < index) nav = goForward(recordPass(nav, parts), parts);
  return nav;
}

describe("positionFromSave", () => {
  it("agrees with the Player for every part, with Forward past the frontier and Back behind it", () => {
    for (let index = 0; index < parts.length; index += 1) {
      const nav = passTo(index);
      for (const frontier of [0, Math.max(index - 1, 0), index]) {
        const stored = save(nav, frontier);
        // Restoring the save and looking where the Player is gives the same place...
        expect(place(positionFromSave(stored, lessons))).toEqual(placeAfterRestore(stored, lessons));
        // ...and so does the live state the save was made from.
        expect(place(positionFromSave(stored, lessons))).toEqual(playerPlace(nav, frontier, lesson, false));
      }
      const behind = goBack(goBack(nav));
      const stored = save(behind, index);
      expect(positionFromSave(stored, lessons)?.beatId).toBe(parts[index].id);
      expect(place(positionFromSave(stored, lessons))).toEqual(placeAfterRestore(stored, lessons));
    }
  });

  it("uses the open part when Forward went past the frontier", () => {
    const nav = goForward(recordPass(createPartNavigation(parts), parts), parts);
    const position = positionFromSave(save(nav, 0), lessons);
    expect(position?.beatId).toBe(parts[1].id);
    expect(position?.beatId).toBe(placeAfterRestore(save(nav, 0), lessons)?.beatId);
  });

  it("agrees with the Player on every published module", () => {
    for (const module of studentModules()) {
      const visible = visibleLessons(module);
      for (const current of visible) {
        let nav = createPartNavigation(current.beats);
        for (let index = 0; index < current.beats.length; index += 1) {
          for (const completed of [false, true]) {
            const stored = saveFrom({ moduleId: module.id, lesson: current, nav, completed, frontier: index });
            expect(place(positionFromSave(stored, visible))).toEqual(placeAfterRestore(stored, visible));
          }
          nav = goForward(recordPass(nav, current.beats), current.beats);
        }
      }
    }
  });

  it("reports a finished lesson as completed", () => {
    const last = parts.length - 1;
    const position = positionFromSave(save(passTo(last), last, true), lessons);
    expect(position).toMatchObject({ lessonId: lesson.id, beatId: parts[last].id, status: "completed" });
  });

  it("sends the code typed at that part, or nothing when the student didn't type there", () => {
    let nav = passTo(2);
    expect(positionFromSave(save(nav, 2), lessons)?.latestCode).toBe("");
    nav = setPartCode(nav, 2, "# half written\n");
    expect(positionFromSave(save(nav, 2), lessons)?.latestCode).toBe("# half written\n");
  });

  it("falls back to the furthest part reached when the open part is gone", () => {
    const stored = { ...save(passTo(2), 1), beatId: "gone" };
    expect(positionFromSave(stored, lessons)?.beatId).toBe(placeAfterRestore(stored, lessons)?.beatId);
    expect(positionFromSave(stored, lessons)).not.toBeNull();
  });

  it("uses the open part when the frontier part is gone", () => {
    const stored = { ...save(passTo(2), 2), frontierBeatId: "gone" };
    expect(positionFromSave(stored, lessons)?.beatId).toBe(parts[2].id);
    expect(place(positionFromSave(stored, lessons))).toEqual(placeAfterRestore(stored, lessons));
  });

  it("is null when neither part is in the lesson any more", () => {
    const stored = { ...save(passTo(2), 2), beatId: "gone", reachedBeatId: "also-gone" };
    expect(positionFromSave(stored, lessons)).toBeNull();
    expect(placeAfterRestore(stored, lessons)).toBeNull();
  });

  it("is null for an unpublished or unknown lesson", () => {
    const module = makeValidModule();
    const draft = module.lessons[1];
    const stored = saveFrom({
      moduleId: module.id,
      lesson: draft,
      nav: createPartNavigation(draft.beats),
      completed: false,
      frontier: 0,
    });
    expect(positionFromSave(stored, visibleLessons(module))).toBeNull();
    expect(placeAfterRestore(stored, visibleLessons(module))).toBeNull();
    expect(positionFromSave({ ...stored, lessonId: "nowhere" }, module.lessons)).toBeNull();
    expect(positionFromSave(stored, module.lessons)?.lessonId).toBe(draft.id);
  });
});

describe("startOf and shouldReport", () => {
  const start = { lessonId: lesson.id, beatId: parts[0].id };

  it("starts at the first part of the first lesson", () => {
    expect(startOf(lessons)).toEqual(start);
    expect(startOf([])).toBeNull();
    expect(startOf([{ id: "empty", beats: [] }])).toBeNull();
  });

  it("never sends a save still at the start", () => {
    const fresh = positionFromSave(save(createPartNavigation(parts), 0), lessons);
    expect(shouldReport(fresh, null, lessons)).toBe(false);
  });

  it("sends a place ahead of the class's, or of the start when the class has nothing", () => {
    const local = positionFromSave(save(passTo(3), 3), lessons);
    expect(shouldReport(local, null, lessons)).toBe(true);
    expect(shouldReport(local, { lessonId: lesson.id, beatId: parts[1].id, status: "in_progress" }, lessons)).toBe(
      true,
    );
    expect(shouldReport(local, { lessonId: lesson.id, beatId: parts[3].id, status: "in_progress" }, lessons)).toBe(
      false,
    );
    expect(shouldReport(local, { lessonId: lesson.id, beatId: parts[5].id, status: "in_progress" }, lessons)).toBe(
      false,
    );
    // A class row for a lesson that is gone is behind anything still in the module.
    expect(shouldReport(local, { lessonId: "gone", beatId: "gone", status: "completed" }, lessons)).toBe(true);
    expect(shouldReport(null, null, lessons)).toBe(false);
  });

  it("sends a lesson finished at the part the class already has", () => {
    const last = parts.length - 1;
    const local = positionFromSave(save(passTo(last), last, true), lessons);
    const row = { lessonId: lesson.id, beatId: parts[last].id, status: "in_progress" as const };
    expect(shouldReport(local, row, lessons)).toBe(true);
    expect(shouldReport(local, { ...row, status: "completed" }, lessons)).toBe(false);
  });
});

describe("saveHasWork", () => {
  it("is false for a module that was only opened", () => {
    expect(saveHasWork(save(createPartNavigation(parts), 0), lessons)).toBe(false);
    // Story parts unlock the next one on their own: being able to go Forward isn't work.
    const opened = save(createPartNavigation(parts), 0);
    expect(saveHasWork({ ...opened, reachedBeatId: parts[1].id }, lessons)).toBe(false);
  });

  it("is true past the start, finished, with a passed part, or with typed code", () => {
    expect(saveHasWork(save(passTo(1), 1), lessons)).toBe(true);
    expect(saveHasWork(save(createPartNavigation(parts), 0, true), lessons)).toBe(true);
    expect(saveHasWork(save(recordPass(createPartNavigation(parts), parts), 0), lessons)).toBe(true);
    expect(saveHasWork(save(setPartCode(createPartNavigation(parts), 0, "# mine\n"), 0), lessons)).toBe(true);
  });

  it("is false for a lesson that is no longer in the module", () => {
    const worked = save(passTo(3), 3);
    expect(saveHasWork({ ...worked, lessonId: "gone" }, lessons)).toBe(false);
    // Passes and code for parts that are gone don't count either.
    const opened = save(createPartNavigation(parts), 0);
    expect(saveHasWork({ ...opened, passed: ["gone"], code: { gone: "x" } }, lessons)).toBe(false);
  });
});

describe("classPlaceWins", () => {
  /** Played on this page before signing in: code typed in each part up to `index`, and passed on the way. */
  function played(index: number): PlaySave {
    let nav = createPartNavigation(parts);
    while (nav.index < index) {
      nav = setPartCode(nav, nav.index, `# mine ${nav.index}\n`);
      nav = goForward(recordPass(nav, parts), parts);
    }
    return save(setPartCode(nav, index, `# mine ${index}\n`), index);
  }

  it("keeps a screen the student played on when the class has the same place (the sign-in just sent it)", () => {
    const here = played(3);
    const local = positionFromSave(here, lessons);
    // At sign-in the class copy is given this very place before the Player looks.
    const row = positionFromSave(here, lessons);
    expect(Object.keys(here.code).length).toBeGreaterThan(1);
    expect(classPlaceWins(local, row, lessons, saveHasWork(here, lessons))).toBe(false);
    // Even with other code at that part from somewhere else: the screen has every part's code.
    expect(classPlaceWins(local, row && { ...row, latestCode: "# elsewhere\n" }, lessons, true)).toBe(false);
  });

  it("opens the class's place when further along, or brings code to a screen with nothing of the student's", () => {
    const opened = save(createPartNavigation(parts), 0);
    const local = positionFromSave(opened, lessons);
    const start = local && { ...local, latestCode: "# typed somewhere else\n" };
    expect(classPlaceWins(local, start, lessons, false)).toBe(true);
    expect(classPlaceWins(local, local, lessons, false)).toBe(false);
    const ahead = positionFromSave(save(passTo(3), 3), lessons);
    expect(classPlaceWins(positionFromSave(played(1), lessons), ahead, lessons, true)).toBe(true);
    expect(classPlaceWins(null, ahead, lessons, false)).toBe(true);
  });

  it("keeps the screen when the class has nothing, or is behind it", () => {
    const here = positionFromSave(played(3), lessons);
    expect(classPlaceWins(here, null, lessons, true)).toBe(false);
    expect(classPlaceWins(here, positionFromSave(save(passTo(1), 1), lessons), lessons, false)).toBe(false);
  });
});

describe("campaignOutline", () => {
  it("lists the modules students see, with published lessons and their part ids only", () => {
    const outline = campaignOutline();
    expect(outline.map((module) => module.id)).toEqual(studentModules().map((module) => module.id));
    for (const module of outline) {
      const full = studentModules().find((item) => item.id === module.id) as Module;
      expect(module.title).toBe(full.title);
      expect(module.lessons).toEqual(
        visibleLessons(full).map((item) => ({
          id: item.id,
          title: item.title,
          beats: item.beats.map((beat) => beat.id),
        })),
      );
    }
  });

  it("leaves out unpublished lessons and modules with none published", () => {
    const fixture = makeValidModule();
    const hidden: Module = {
      ...fixture,
      id: "hidden",
      lessons: fixture.lessons.map((item) => ({ ...item, published: false })),
    };
    expect(campaignOutline([fixture, hidden])).toEqual([
      {
        id: fixture.id,
        title: fixture.title,
        lessons: [{ id: "gate", title: "The Gate", beats: ["arrive", "courtyard"] }],
      },
    ]);
  });

  it("places a save the same way from the outline as from the module", () => {
    const outline = campaignOutline().find((module) => module.id === emberkeepModule.id);
    expect(outline).toBeDefined();
    const fromOutline: LessonOutline[] = outlineLessons(outline!);
    for (let index = 0; index < parts.length; index += 1) {
      const stored = save(passTo(index), index, index === parts.length - 1);
      expect(positionFromSave(stored, fromOutline)).toEqual(positionFromSave(stored, lessons));
      expect(isAhead(positionFromSave(stored, fromOutline)!, startOf(fromOutline)!, fromOutline)).toBe(
        isAhead(positionFromSave(stored, lessons)!, startOf(lessons)!, lessons),
      );
    }
  });
});

/** Three lessons of three parts each, like a module with more than one lesson (all real modules have one today). */
const threeLessons: LessonOutline[] = ["one", "two", "three"].map((id) => ({
  id,
  beats: [{ id: `${id}-a` }, { id: `${id}-b` }, { id: `${id}-c` }],
}));
const mark = { at: "2026-12-02T10:00:00.000Z", by: "teacher@example.org" };

describe("markedLessons", () => {
  it("reads lesson marks and the module mark for one module only", () => {
    const marks = { "m/one": mark, "m/three": mark, "other/two": mark, other: mark, "m/": mark };
    const read = markedLessons("m", marks);
    expect([...read.lessonIds].sort()).toEqual(["one", "three"]);
    expect(read.moduleMarked).toBe(false);
    expect(markedLessons("other", marks)).toEqual({ lessonIds: new Set(["two"]), moduleMarked: true });
    expect(markedLessons("m", {})).toEqual({ lessonIds: new Set(), moduleMarked: false });
  });
});

describe("teacherFloor", () => {
  it("is the end of the furthest marked lesson, finished", () => {
    expect(teacherFloor(threeLessons, ["one", "two"])).toEqual({
      lessonId: "two",
      beatId: "two-c",
      status: "completed",
    });
    expect(teacherFloor(threeLessons, new Set(["two", "one"]))?.lessonId).toBe("two");
    expect(teacherFloor(threeLessons, [])).toBeNull();
  });

  it("counts a module mark as every lesson", () => {
    expect(teacherFloor(threeLessons, [], true)).toEqual({ lessonId: "three", beatId: "three-c", status: "completed" });
    expect(teacherFloor([], [], true)).toBeNull();
  });

  it("ignores marks on lessons that aren't published or are gone", () => {
    const module = makeValidModule();
    const published = visibleLessons(module);
    expect(teacherFloor(published, ["hall"])).toBeNull();
    expect(teacherFloor(published, ["hall", "gate"])).toEqual({
      lessonId: "gate",
      beatId: "courtyard",
      status: "completed",
    });
    // A module mark covers the published lessons only.
    expect(teacherFloor(published, [], true)?.lessonId).toBe("gate");
    // Once "hall" is published, its mark counts.
    const both = module.lessons.map((item) => ({ ...item, published: true }));
    expect(teacherFloor(visibleLessons({ ...module, lessons: both }), ["hall", "gate"])?.lessonId).toBe("hall");
    expect(teacherFloor(threeLessons, ["gone"])).toBeNull();
  });

  it("skips a lesson with no parts", () => {
    const withEmpty = [...threeLessons, { id: "empty", beats: [] }];
    expect(teacherFloor(withEmpty, [], true)?.lessonId).toBe("three");
    expect(teacherFloor(withEmpty, ["empty"])).toBeNull();
  });

  it("works on the real modules, where a lesson mark and a module mark are the same", () => {
    for (const module of studentModules()) {
      const visible = visibleLessons(module);
      const last = visible[visible.length - 1];
      expect(teacherFloor(visible, [last.id])).toEqual(teacherFloor(visible, [], true));
      expect(teacherFloor(visible, [last.id])?.beatId).toBe(last.beats[last.beats.length - 1].id);
    }
  });
});

describe("withTeacherFloor", () => {
  const floor = teacherFloor(threeLessons, ["two"]);
  const row = (lessonId: string, beatId: string, status: "in_progress" | "completed" = "in_progress") => ({
    lessonId,
    beatId,
    status,
    latestCode: "print('mine')\n",
    updatedAt: "2026-12-01T09:00:00.000Z",
  });

  it("raises a row that is behind the floor, keeping the student's last code", () => {
    expect(withTeacherFloor(row("one", "one-b"), floor, threeLessons)).toEqual({
      lessonId: "two",
      beatId: "two-c",
      status: "completed",
      latestCode: "print('mine')\n",
    });
    // The end of the marked lesson, not yet finished by the student, is behind it too.
    expect(withTeacherFloor(row("two", "two-c"), floor, threeLessons)?.status).toBe("completed");
  });

  it("gives back the row itself when it is level with the floor or past it", () => {
    for (const ahead of [row("two", "two-c", "completed"), row("three", "three-a")]) {
      expect(withTeacherFloor(ahead, floor, threeLessons)).toBe(ahead);
    }
  });

  it("stands in for a missing row or one whose lesson is gone, and does nothing without a floor", () => {
    expect(withTeacherFloor(null, floor, threeLessons)).toEqual({ ...floor, latestCode: "" });
    expect(withTeacherFloor(undefined, floor, threeLessons)?.lessonId).toBe("two");
    expect(withTeacherFloor(row("gone", "gone"), floor, threeLessons)?.lessonId).toBe("two");
    const behind = row("one", "one-a");
    expect(withTeacherFloor(behind, null, threeLessons)).toBe(behind);
    expect(withTeacherFloor(null, null, threeLessons)).toBeNull();
  });
});

describe("floorMove", () => {
  const floorAt = (lessonId: string) => teacherFloor(threeLessons, [lessonId]);

  it("does nothing without a floor, past it, or once the student finished the marked lesson", () => {
    expect(floorMove(threeLessons, null, "one", false)).toEqual({ kind: "none" });
    expect(floorMove(threeLessons, floorAt("one"), "two", false)).toEqual({ kind: "none" });
    expect(floorMove(threeLessons, floorAt("two"), "two", true)).toEqual({ kind: "none" });
    expect(floorMove(threeLessons, floorAt("two"), "gone", false)).toEqual({ kind: "none" });
  });

  it("opens the marked lesson in place when it is the one on screen", () => {
    expect(floorMove(threeLessons, floorAt("two"), "two", false)).toEqual({ kind: "complete" });
    expect(floorMove(threeLessons, floorAt("three"), "three", false)).toEqual({ kind: "complete" });
  });

  it("opens the lesson after a later marked lesson, or the end of the last one", () => {
    expect(floorMove(threeLessons, floorAt("two"), "one", false)).toEqual({
      kind: "open",
      lessonIndex: 2,
      atEnd: false,
    });
    expect(floorMove(threeLessons, floorAt("three"), "one", true)).toEqual({
      kind: "open",
      lessonIndex: 2,
      atEnd: true,
    });
  });
});

describe("markTakenBack", () => {
  const floorAt = (...lessonIds: string[]) => teacherFloor(threeLessons, lessonIds);
  const openAt = (lessonIndex: number, atEnd: boolean) => ({ kind: "open", lessonIndex, atEnd });

  it("locks a lesson opened in place back up once nothing counts it as done", () => {
    const opened = { openedLessonId: "two" };
    expect(markTakenBack(threeLessons, null, opened)).toBe("close");
    expect(markTakenBack(threeLessons, floorAt("one"), opened)).toBe("close");
    expect(markTakenBack(threeLessons, floorAt("two"), opened)).toBe("none");
    // A mark on a later lesson still counts this one as done (and floorMove then moves the student on).
    expect(markTakenBack(threeLessons, floorAt("three"), opened)).toBe("none");
    expect(floorMove(threeLessons, floorAt("three"), "two", false)).toEqual(openAt(2, true));
    expect(markTakenBack(threeLessons, null, {})).toBe("none");
  });

  it("gives the student their own place back when the floor moves back to an earlier lesson", () => {
    // "two" was marked while the student was in "one": they were moved on to "three", with their place held.
    expect(floorMove(threeLessons, floorAt("two"), "one", false)).toEqual(openAt(2, false));
    const opened = { heldBy: "two" };
    expect(markTakenBack(threeLessons, floorAt("one", "two"), opened)).toBe("none");
    // The teacher takes back "two" but "one" stays marked: back to "one", which then opens in place.
    expect(markTakenBack(threeLessons, floorAt("one"), opened)).toBe("restore");
    expect(floorMove(threeLessons, floorAt("one"), "one", false)).toEqual({ kind: "complete" });
    expect(markTakenBack(threeLessons, null, opened)).toBe("restore");
  });

  it("opens the start of the lesson after a marked one when a module mark goes but that lesson mark stays", () => {
    // A module mark while the student is in "one": the last lesson opens at its end, held and opened by the mark.
    const floor = teacherFloor(threeLessons, ["two"], true);
    expect(floorMove(threeLessons, floor, "one", false)).toEqual(openAt(2, true));
    const opened = { heldBy: "three", openedLessonId: "three" };
    expect(markTakenBack(threeLessons, floor, opened)).toBe("none");
    // The module mark goes, "two" stays: the student's place in "one" comes back, then they go on to "three".
    expect(markTakenBack(threeLessons, floorAt("two"), opened)).toBe("restore");
    expect(floorMove(threeLessons, floorAt("two"), "one", false)).toEqual(openAt(2, false));
  });

  it("brings back the held save after Continue past a lesson only the mark finished", () => {
    // "two" opened in place by its mark; Continue from its end (not the student's own) opens "three", holding "two".
    expect(floorMove(threeLessons, floorAt("two"), "two", false)).toEqual({ kind: "complete" });
    const held = { heldBy: "two" };
    expect(markTakenBack(threeLessons, floorAt("two"), held)).toBe("none");
    expect(floorMove(threeLessons, floorAt("two"), "three", false)).toEqual({ kind: "none" });
    expect(markTakenBack(threeLessons, null, held)).toBe("restore");
    // The held save is the student's own place in "two": restoring it gives back what they did, no more.
    const own = passTo(3);
    const kept = save(earnedNavigation(completeNavigation(own, parts), earnedParts(own), 3, parts), 3);
    expect(positionFromSave(kept, lessons)).toEqual(positionFromSave(save(own, 3), lessons));
    // A lesson the mark opened later, in the lesson the student was moved to, goes first when only its mark goes.
    expect(markTakenBack(threeLessons, floorAt("two"), { heldBy: "two", openedLessonId: "three" })).toBe("close");
    expect(markTakenBack(threeLessons, floorAt("one"), { heldBy: "two", openedLessonId: "three" })).toBe("restore");
  });
});

describe("a marked lesson in this browser's save", () => {
  it("never reports more than the student did: the save is made without what the mark opened", () => {
    const own = passTo(3);
    const before = positionFromSave(save(own, 3), lessons);
    // The mark opens every part; the student goes Forward to the end without passing anything more.
    let shown = completeNavigation(own, parts);
    while (shown.index < parts.length - 1) shown = goForward(shown, parts);
    const kept = save(earnedNavigation(shown, earnedParts(own), 3, parts), 3);
    expect(positionFromSave(kept, lessons)).toEqual(before);
    expect(shouldReport(positionFromSave(kept, lessons), before, lessons)).toBe(false);
    // Saved with what the mark opened, the class would hear the student reached the end.
    const leaked = save(shown, 3);
    expect(shouldReport(positionFromSave(leaked, lessons), before, lessons)).toBe(true);
  });

  it("opens again where the student got to, with only their own passes", () => {
    const own = passTo(3);
    const kept = save(earnedNavigation(completeNavigation(own, parts), earnedParts(own), 3, parts), 3);
    const restored = restoreSave(kept, lessons);
    expect(restored?.nav.passed).toEqual(own.passed);
    expect(restored?.nav.unlocked).toBe(own.unlocked);
    expect(restored?.completed).toBe(false);
  });
});
