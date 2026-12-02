import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A fresh copy of the freeze and of everything that checks it, so one test's freeze can't leak into the next. */
async function freshModules() {
  vi.resetModules();
  const freeze = await import("./browser-freeze");
  const progress = await import("./course/progress");
  const claim = await import("./cloud/claim");
  const transfer = await import("./cloud/transfer");
  return { ...freeze, ...progress, ...claim, ...transfer };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

describe("freezeBrowserStorage", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("starts unfrozen and stays frozen once frozen", async () => {
    const { browserStorageFrozen, freezeBrowserStorage } = await freshModules();
    expect(browserStorageFrozen()).toBe(false);
    freezeBrowserStorage();
    freezeBrowserStorage();
    expect(browserStorageFrozen()).toBe(true);
  });

  it("stops the course store from writing back progress that was just cleared", async () => {
    const m = await freshModules();
    const storage = memoryStorage();
    const store = m.createProgressStore(() => storage, { debounceMs: 300, frozen: m.browserStorageFrozen });
    store.update(m.withRead("u/a"));
    store.flush();
    expect(storage.getItem(m.PROGRESS_KEY)).toContain("u/a");

    // Another student signs in: the saves are cleared while a write is still waiting, then the page reloads.
    store.update(m.withRead("u/b"));
    storage.removeItem(m.PROGRESS_KEY);
    m.freezeBrowserStorage();
    vi.advanceTimersByTime(1000);
    store.flush(); // the page closing
    expect(storage.getItem(m.PROGRESS_KEY)).toBeNull();
    // The page still shows the change until it reloads.
    expect(store.get().read).toEqual({ "u/a": true, "u/b": true });
  });

  it("stops the owner, set-aside and merge code from writing", async () => {
    const m = await freshModules();
    const storage = memoryStorage({ [m.PROGRESS_KEY]: JSON.stringify(m.withRead("u/a")(m.emptyProgress())) });
    m.freezeBrowserStorage();
    const before = new Map(storage.values);
    expect(m.setOwner(storage, "uid-ben")).toBe(false);
    expect(m.setAside(storage, { ownerUid: "uid-ava" })).toBe(false);
    const work = { course: m.withRead("u/b")(m.emptyProgress()), campaign: {}, extra: {} };
    expect(m.mergeIntoBrowser(storage, work, [])).toBeNull();
    expect(storage.values).toEqual(before);
  });

  it("lets a store that checks the freeze write until it is frozen", async () => {
    const m = await freshModules();
    const storage = memoryStorage();
    const store = m.createProgressStore(() => storage, { debounceMs: 300, frozen: m.browserStorageFrozen });
    store.update(m.withRead("u/a"));
    vi.advanceTimersByTime(300);
    expect(storage.getItem(m.PROGRESS_KEY)).toContain("u/a");
  });

  it("stops the page's own course store, which saves as the page closes", async () => {
    const storage = memoryStorage();
    const pageListeners: Record<string, (() => void)[]> = {};
    const listen = (type: string, listener: () => void) => {
      (pageListeners[type] ??= []).push(listener);
    };
    vi.stubGlobal("window", { localStorage: storage, addEventListener: listen, removeEventListener: () => undefined });
    vi.stubGlobal("document", { visibilityState: "visible", addEventListener: listen });
    const m = await freshModules();
    const unsubscribe = m.subscribeCourseProgress(() => undefined);
    const closePage = () => {
      for (const listener of pageListeners.pagehide ?? []) listener();
    };

    m.markRead("u/a");
    closePage();
    expect(storage.getItem(m.PROGRESS_KEY)).toContain("u/a");

    // Another student signs in while a change is still waiting: the saves are cleared, then the page reloads.
    m.markRead("u/b");
    storage.removeItem(m.PROGRESS_KEY);
    m.freezeBrowserStorage();
    closePage();
    vi.advanceTimersByTime(5000);
    expect(storage.getItem(m.PROGRESS_KEY)).toBeNull();
    unsubscribe();
  });
});
