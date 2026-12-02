import emberkeep from "../../../content/modules/emberkeep/first-words.json";
import friendsInLowPlaces from "../../../content/modules/friends-in-low-places/module.json";
import leylinesAwaken from "../../../content/modules/leylines-awaken/module.json";
import trainingGrounds from "../../../content/modules/training-grounds/module.json";
import type { CampaignModuleOutline } from "./position";
import { moduleSchema, type Module } from "./schema";

export const bundledModules: Module[] = [emberkeep, leylinesAwaken, friendsInLowPlaces, trainingGrounds].map((raw) =>
  moduleSchema.parse(raw),
);

export function findModule(id: string): Module | undefined {
  return bundledModules.find((module) => module.id === id);
}

export function studentModules(modules: Module[] = bundledModules): Module[] {
  return modules
    .filter((module) => module.lessons.some((lesson) => lesson.published))
    .slice()
    .sort((left, right) => {
      const leftOrder = left.campaign?.order ?? Number.POSITIVE_INFINITY;
      const rightOrder = right.campaign?.order ?? Number.POSITIVE_INFINITY;
      return leftOrder - rightOrder;
    });
}

/**
 * The modules students see, as ids, titles and part ids (published lessons only). Call it on the server and pass
 * the result down: the outline is small enough for every page, the modules themselves are not.
 */
export function campaignOutline(modules: Module[] = bundledModules): CampaignModuleOutline[] {
  return studentModules(modules).map((module) => ({
    id: module.id,
    title: module.title,
    lessons: module.lessons
      .filter((lesson) => lesson.published)
      .map((lesson) => ({ id: lesson.id, title: lesson.title, beats: lesson.beats.map((beat) => beat.id) })),
  }));
}
