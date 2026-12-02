/**
 * Stops this page from saving a student's work in the browser again. Called right before the page reloads after
 * clearing or moving a student's saves (another student signed in, "No, it isn't mine", a file was added, signing
 * out). Without it, a save that was still waiting (the course store, the Player's autosave) runs as the page closes
 * and writes the last student's work back where it was just cleared.
 *
 * The reload starts a fresh page, and with it a fresh, unfrozen copy of this flag.
 */
let frozen = false;

export function freezeBrowserStorage(): void {
  frozen = true;
}

/** True once this page must not write a student's saves to the browser any more. */
export function browserStorageFrozen(): boolean {
  return frozen;
}
