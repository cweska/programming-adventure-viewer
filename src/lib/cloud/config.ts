/**
 * Firebase settings for class accounts. Every value is public web-app config (the same class as an API key on a
 * Firebase web app), set at build time. When any required value is missing, class accounts are off and the site
 * works exactly as before: progress stays in this browser.
 *
 * Next.js only inlines NEXT_PUBLIC_* values written out in full, so each one is read by name. The end-to-end tests
 * build with NEXT_PUBLIC_FIREBASE_EMULATORS=1 instead, and the site then uses the local Firebase emulators.
 */
import school from "../../../firebase/school.json";

export type CloudConfig = {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
};

/**
 * The school's Google Workspace domain. Students sign in with an account on it. It lives in firebase/school.json
 * so the site and the Firestore rules (rewritten from that file before each deploy) can never disagree.
 */
export const SCHOOL_DOMAIN = school.domain.trim().toLowerCase().replace(/^@/, "");

/**
 * The settings the end-to-end tests use with the local Firebase emulators (NEXT_PUBLIC_FIREBASE_EMULATORS=1). The
 * project id must match the `--project` the emulators start with. None of these reach a real Firebase project.
 */
export const EMULATOR_CONFIG: CloudConfig = {
  apiKey: "demo-key",
  authDomain: "demo-emberkeep.firebaseapp.com",
  projectId: "demo-emberkeep",
  appId: "demo-app",
};

export function readCloudConfig(env: Record<string, string | undefined>): CloudConfig | null {
  // With the emulators on, one setting is enough: anything not set comes from the demo settings.
  const fallback: Partial<CloudConfig> = env.NEXT_PUBLIC_FIREBASE_EMULATORS === "1" ? EMULATOR_CONFIG : {};
  const read = (value: string | undefined, key: keyof CloudConfig) => (value ?? "").trim() || (fallback[key] ?? "");
  const config = {
    apiKey: read(env.NEXT_PUBLIC_FIREBASE_API_KEY, "apiKey"),
    authDomain: read(env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN, "authDomain"),
    projectId: read(env.NEXT_PUBLIC_FIREBASE_PROJECT_ID, "projectId"),
    appId: read(env.NEXT_PUBLIC_FIREBASE_APP_ID, "appId"),
  };
  if (!config.apiKey || !config.authDomain || !config.projectId || !config.appId) return null;
  return config;
}

export const cloudConfig: CloudConfig | null = readCloudConfig({
  NEXT_PUBLIC_FIREBASE_API_KEY: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  NEXT_PUBLIC_FIREBASE_APP_ID: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  NEXT_PUBLIC_FIREBASE_EMULATORS: process.env.NEXT_PUBLIC_FIREBASE_EMULATORS,
});

/** True when the site was built with Firebase settings: students sign in and progress saves to the class. */
export const cloudEnabled = cloudConfig !== null;

/** Join codes are matched without case or spaces, so "ember 3" and "EMBER3" are the same class. */
export function normalizeJoinCode(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

export function isValidJoinCode(value: string): boolean {
  return /^[A-Z0-9-]{4,20}$/.test(value);
}
