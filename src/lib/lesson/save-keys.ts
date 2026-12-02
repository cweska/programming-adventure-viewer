/**
 * The names a campaign module's saves have in this browser. Nothing is imported here: the class sign-in, which every
 * page loads, clears these keys, and must not bring the save format's checks (zod) onto every page with it.
 */

/** The saved play of one module. */
export const SAVE_PREFIX = "emberkeep-autosave:";
/** The last prompt typed in each conversation part of one module (only ever kept in this browser). */
export const PROMPTS_PREFIX = "emberkeep-prompts:";
/** The code that passed each part of one module. Later parts can build on it. */
export const PASSED_PREFIX = "emberkeep-passed:";

export function saveKey(moduleId: string): string {
  return `${SAVE_PREFIX}${moduleId}`;
}
