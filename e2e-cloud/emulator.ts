/**
 * Helpers for the class-accounts tests: the Firebase emulators' REST endpoints (clear, seed, read), and signing in
 * a made-up Google account in the page. `Authorization: Bearer owner` lets the test runner past the rules; the page
 * itself always goes through them.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";

export const PROJECT = "demo-emberkeep";
const FIRESTORE = "http://127.0.0.1:8080";
const AUTH = "http://127.0.0.1:9099";
const DOCUMENTS = `${FIRESTORE}/v1/projects/${PROJECT}/databases/(default)/documents`;
const OWNER = { Authorization: "Bearer owner", "Content-Type": "application/json" };

/** The school's domain, from the one place it is set. */
const { domain } = JSON.parse(readFileSync(path.join(process.cwd(), "firebase/school.json"), "utf8")) as {
  domain: string;
};
export const SCHOOL_DOMAIN = domain.trim().toLowerCase().replace(/^@/, "");

export function school(name: string): string {
  return `${name}@${SCHOOL_DOMAIN}`;
}

/** A made-up Google account. `sub` is Google's id for it; the emulator gives the account its own uid. */
export type Account = { sub: string; email: string; name: string };

async function ok(response: Response, what: string): Promise<Response> {
  if (!response.ok) throw new Error(`${what}: ${response.status} ${await response.text()}`);
  return response;
}

/** Removes every document and every account, so each test starts from nothing. */
export async function reset(): Promise<void> {
  await ok(
    await fetch(`${FIRESTORE}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" }),
    "clear Firestore",
  );
  await ok(await fetch(`${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: "DELETE" }), "clear accounts");
}

type Value =
  | { stringValue: string }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { nullValue: null }
  | { arrayValue: { values?: Value[] } }
  | { mapValue: { fields?: Record<string, Value> } }
  | { timestampValue: string };

function toValue(value: unknown): Value {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toValue) } };
  if (typeof value === "object") return { mapValue: { fields: toFields(value as Record<string, unknown>) } };
  throw new Error(`Can't store ${typeof value} in a test document.`);
}

function toFields(data: Record<string, unknown>): Record<string, Value> {
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, toValue(value)]));
}

function fromValue(value: Value): unknown {
  if ("stringValue" in value) return value.stringValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("nullValue" in value) return null;
  if ("timestampValue" in value) return value.timestampValue;
  if ("arrayValue" in value) return (value.arrayValue.values ?? []).map(fromValue);
  if ("mapValue" in value) return fromFields(value.mapValue.fields ?? {});
  throw new Error(`A test document holds a value these helpers don't read: ${JSON.stringify(value)}`);
}

function fromFields(fields: Record<string, Value>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, fromValue(value)]));
}

/** "admins/t@school.org" → a URL path with each segment escaped. */
function docUrl(docPath: string): string {
  return `${DOCUMENTS}/${docPath.split("/").map(encodeURIComponent).join("/")}`;
}

/** Writes a whole document, past the rules. */
export async function seed(docPath: string, data: Record<string, unknown>): Promise<void> {
  await ok(
    await fetch(docUrl(docPath), { method: "PATCH", headers: OWNER, body: JSON.stringify({ fields: toFields(data) }) }),
    `seed ${docPath}`,
  );
}

/** A document's fields, or null when there is no such document. */
export async function readDoc(docPath: string): Promise<Record<string, unknown> | null> {
  const response = await fetch(docUrl(docPath), { headers: OWNER });
  if (response.status === 404) return null;
  const body = (await (await ok(response, `read ${docPath}`)).json()) as { fields?: Record<string, Value> };
  return fromFields(body.fields ?? {});
}

/** The uid the emulator gave the account with this email (it is not the account's `sub`). */
export async function uidOf(email: string): Promise<string> {
  const response = await ok(
    await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:lookup`, {
      method: "POST",
      headers: OWNER,
      body: JSON.stringify({ email: [email] }),
    }),
    `look up ${email}`,
  );
  const body = (await response.json()) as { users?: { localId: string }[] };
  const uid = body.users?.[0]?.localId;
  if (!uid) throw new Error(`No account for ${email}.`);
  return uid;
}

/**
 * Signs `account` in on the page through the emulator build's hook, and resolves to its uid. The page may reload
 * in the middle (the sign-in sets another student's saved work aside, then starts fresh), which ends the evaluate:
 * that is fine, the sign-in is kept. Waits until the account strip shows who is signed in.
 */
export async function signIn(page: Page, account: Account): Promise<string> {
  await expect(page.getByTestId("signin-google")).toBeVisible();
  await page.waitForFunction(() => window.__emberkeepEmulator !== undefined);
  try {
    await page.evaluate((claims) => window.__emberkeepEmulator?.signIn(claims), account);
  } catch (error) {
    const message = String(error);
    if (!/Execution context was destroyed|navigation|Target page, context or browser has been closed/i.test(message)) {
      throw error;
    }
  }
  await expect(page.getByTestId("account-name")).toContainText(account.name);
  return uidOf(account.email);
}

/** Puts entries in this browser's localStorage, then reloads so the site reads them the way a student's would. */
export async function seedBrowser(page: Page, entries: Record<string, string>): Promise<void> {
  await page.evaluate((items) => {
    for (const [key, value] of Object.entries(items)) window.localStorage.setItem(key, value);
  }, entries);
  await page.reload();
}

/** This browser's localStorage entry, or null. */
export function browserItem(page: Page, key: string): Promise<string | null> {
  return page.evaluate((storageKey) => window.localStorage.getItem(storageKey), key);
}

/** Makes the page think its tab was hidden (switching tabs, closing the laptop), which sends saves at once. */
export async function hideTab(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

/** And back (the page keeps working normally afterwards). */
export async function showTab(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
}
