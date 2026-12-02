import { describe, expect, it } from "vitest";
import { EMULATOR_CONFIG, readCloudConfig } from "./config";

const REAL = {
  NEXT_PUBLIC_FIREBASE_API_KEY: " key ",
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: "emberkeep.firebaseapp.com",
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: "emberkeep",
  NEXT_PUBLIC_FIREBASE_APP_ID: "1:2:web:3",
};

describe("readCloudConfig", () => {
  it("is off with nothing set, or with any one value missing", () => {
    expect(readCloudConfig({})).toBeNull();
    expect(readCloudConfig({ ...REAL, NEXT_PUBLIC_FIREBASE_APP_ID: " " })).toBeNull();
    const noProject = { ...REAL, NEXT_PUBLIC_FIREBASE_PROJECT_ID: undefined, NEXT_PUBLIC_FIREBASE_EMULATORS: "" };
    expect(readCloudConfig(noProject)).toBeNull();
  });

  it("reads the four settings, trimmed", () => {
    expect(readCloudConfig(REAL)).toEqual({
      apiKey: "key",
      authDomain: "emberkeep.firebaseapp.com",
      projectId: "emberkeep",
      appId: "1:2:web:3",
    });
  });

  it("with the emulator flag alone, uses the demo project the emulators start with", () => {
    expect(readCloudConfig({ NEXT_PUBLIC_FIREBASE_EMULATORS: "1" })).toEqual({
      apiKey: "demo-key",
      authDomain: "demo-emberkeep.firebaseapp.com",
      projectId: "demo-emberkeep",
      appId: "demo-app",
    });
    expect(EMULATOR_CONFIG.projectId).toBe("demo-emberkeep");
  });

  it("with the emulator flag, a value that is set still wins, and only exactly \"1\" turns it on", () => {
    const oneSet = { NEXT_PUBLIC_FIREBASE_EMULATORS: "1", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-other" };
    expect(readCloudConfig(oneSet)).toEqual({ ...EMULATOR_CONFIG, projectId: "demo-other" });
    expect(readCloudConfig({ NEXT_PUBLIC_FIREBASE_EMULATORS: "true" })).toBeNull();
    expect(readCloudConfig({ NEXT_PUBLIC_FIREBASE_EMULATORS: "0" })).toBeNull();
  });
});
