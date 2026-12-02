/**
 * How a campaign module's play is saved in this browser (localStorage "emberkeep-autosave:<moduleId>").
 * Only zod here: the class sign-in and the progress file read saves, and must not pull in the lessons or the
 * Player. The key names are in save-keys.ts, which has no zod, for code that only clears saves.
 */
import { z } from "zod";

export { PASSED_PREFIX, PROMPTS_PREFIX, SAVE_PREFIX, saveKey } from "./save-keys";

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
