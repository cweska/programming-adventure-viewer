/**
 * Firebase settings for class accounts. Every value is public web-app config (the same class as an API key on a
 * Firebase web app), set at build time. When any required value is missing, class accounts are off and the site
 * works exactly as before: progress stays in this browser.
 *
 * Next.js only inlines NEXT_PUBLIC_* values written out in full, so each one is read by name.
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

export function readCloudConfig(env: Record<string, string | undefined>): CloudConfig | null {
  const config = {
    apiKey: (env.NEXT_PUBLIC_FIREBASE_API_KEY ?? "").trim(),
    authDomain: (env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ?? "").trim(),
    projectId: (env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "").trim(),
    appId: (env.NEXT_PUBLIC_FIREBASE_APP_ID ?? "").trim(),
  };
  if (!config.apiKey || !config.authDomain || !config.projectId || !config.appId) return null;
  return config;
}

export const cloudConfig: CloudConfig | null = readCloudConfig({
  NEXT_PUBLIC_FIREBASE_API_KEY: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  NEXT_PUBLIC_FIREBASE_APP_ID: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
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
