/**
 * Firebase settings for class accounts. Every value is public web-app config (the same class as an API key on a
 * Firebase web app), set at build time. When any required value is missing, class accounts are off and the site
 * works exactly as before: progress stays in this browser.
 *
 * Next.js only inlines NEXT_PUBLIC_* values written out in full, so each one is read by name.
 */
export type CloudConfig = {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  /** The school's Google Workspace domain. Students sign in with an account on it. */
  schoolDomain: string;
};

/** Username accounts (made by the teacher's script) sign in as `${username}@${STUDENT_LOGIN_DOMAIN}`. Never mailed. */
export const STUDENT_LOGIN_DOMAIN = "students.invalid";

export function readCloudConfig(env: Record<string, string | undefined>): CloudConfig | null {
  const config = {
    apiKey: (env.NEXT_PUBLIC_FIREBASE_API_KEY ?? "").trim(),
    authDomain: (env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ?? "").trim(),
    projectId: (env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "").trim(),
    appId: (env.NEXT_PUBLIC_FIREBASE_APP_ID ?? "").trim(),
    schoolDomain: (env.NEXT_PUBLIC_SCHOOL_DOMAIN ?? "").trim().toLowerCase().replace(/^@/, ""),
  };
  if (!config.apiKey || !config.authDomain || !config.projectId || !config.appId) return null;
  return config;
}

export const cloudConfig: CloudConfig | null = readCloudConfig({
  NEXT_PUBLIC_FIREBASE_API_KEY: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  NEXT_PUBLIC_FIREBASE_APP_ID: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  NEXT_PUBLIC_SCHOOL_DOMAIN: process.env.NEXT_PUBLIC_SCHOOL_DOMAIN,
});

/** True when the site was built with Firebase settings: students sign in and progress saves to the class. */
export const cloudEnabled = cloudConfig !== null;

/** A username as the teacher typed it in the roster: lower case, letters, digits, dots, dashes and underscores. */
export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

export function isValidUsername(value: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{1,39}$/.test(value);
}

export function usernameEmail(username: string): string {
  return `${normalizeUsername(username)}@${STUDENT_LOGIN_DOMAIN}`;
}

/** Join codes are matched without case or spaces, so "ember 3" and "EMBER3" are the same class. */
export function normalizeJoinCode(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

export function isValidJoinCode(value: string): boolean {
  return /^[A-Z0-9-]{4,20}$/.test(value);
}
