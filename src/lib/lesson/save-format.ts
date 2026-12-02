/**
 * How a campaign module's play is saved in this browser (localStorage "emberkeep-autosave:<moduleId>").
 * Only zod here: the class sign-in and the progress file read saves on every page, and must not pull in the
 * lessons or the Player.
 */
import { z } from "zod";

/** The saved play of one module. */
export const SAVE_PREFIX = "emberkeep-autosave:";
/** The last prompt typed in each conversation part of one module (only ever kept in this browser). */
export const PROMPTS_PREFIX = "emberkeep-prompts:";
/** The code that passed each part of one module. Later parts can build on it. */
export const PASSED_PREFIX = "emberkeep-passed:";

// Parts and lessons are saved by id, not position, so a save still opens after a lesson is edited.
export const playSaveSchema = z.object({
  version: z.literal(1),
  moduleId: z.string().min(1),
  lessonId: z.string().min(1),
  beatId: z.string().min(1),
  reachedBeatId: z.string().min(1),
  frontierBeatId: z.string().min(1),
  completed: z.boolean(),
  passed: z.array(z.string()),
  code: z.record(z.string()),
  savedAt: z.string(),
});

export type PlaySave = z.infer<typeof playSaveSchema>;

export function saveKey(moduleId: string): string {
  return `${SAVE_PREFIX}${moduleId}`;
}

/** The save, or null when it is missing, broken, or belongs to another module. Never throws. */
export function parseSave(raw: string | null, moduleId: string): PlaySave | null {
  if (!raw) return null;
  try {
    const parsed = playSaveSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || parsed.data.moduleId !== moduleId) return null;
    return parsed.data;
  } catch {
    return null;
  }
}
