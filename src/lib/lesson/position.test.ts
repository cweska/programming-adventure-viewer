import { describe, expect, it } from "vitest";
import { restoreSave, saveFrom } from "./autosave";
import { emberkeepModule } from "./emberkeep";
import { makeValidModule } from "./fixtures";
import { campaignOutline, studentModules } from "./modules";
import { createPartNavigation, goBack, goForward, recordPass, setPartCode, type PartNavigation } from "./navigation";
import {
  isAhead,
  outlineLessons,
  positionFromSave,
  saveHasWork,
  shouldReport,
  startOf,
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
