#!/usr/bin/env node
/**
 * Makes username accounts for students who can't use school Google sign-in.
 *
 *   node create-students.mjs roster.csv --project <firebase-project-id>          (a dry run: shows what it would do)
 *   node create-students.mjs roster.csv --project <firebase-project-id> --yes    (makes the accounts)
 *
 * roster.csv has a header row with `username` and `name` (and optionally `password`):
 *   username,name
 *   ava.r,Ava R.
 *
 * Sign-in for this script: a service account key for the project (Firebase console > Project settings >
 * Service accounts > Generate new private key), with GOOGLE_APPLICATION_CREDENTIALS set to the key file's path.
 * Keep that key and the logins file this writes off GitHub and out of shared folders.
 *
 * Each account signs in on the site as its username and password. The script marks it as a student account
 * (custom claim student=true), which the Firestore rules require. An account that already exists keeps its
 * password unless --reset-passwords is given.
 */
import { randomInt } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const LOGIN_DOMAIN = "students.invalid";
const WORDS = [
  "amber", "anvil", "badger", "beacon", "bramble", "candle", "cedar", "comet", "copper", "dragon", "ember",
  "falcon", "fern", "forge", "garnet", "glacier", "griffin", "harbor", "hollow", "iron", "jade", "lantern",
  "maple", "meadow", "mossy", "nimbus", "oak", "onyx", "otter", "pebble", "quartz", "raven", "river", "rune",
  "sage", "spark", "stone", "thistle", "tiger", "torch", "willow", "wizard",
];

function parseArgs(argv) {
  const args = { file: "", project: "", yes: false, reset: false };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--project") args.project = argv[++index] ?? "";
    else if (value === "--yes") args.yes = true;
    else if (value === "--reset-passwords") args.reset = true;
    else if (!args.file) args.file = value;
  }
  return args;
}

/** A small CSV reader: quoted fields, commas and doubled quotes inside quotes. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field);
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  return rows;
}

function makePassword() {
  const pick = () => WORDS[randomInt(WORDS.length)];
  return `${pick()}-${pick()}-${randomInt(10, 100)}`;
}

function csvCell(value) {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.file || !args.project) {
    console.error("Usage: node create-students.mjs roster.csv --project <firebase-project-id> [--yes] [--reset-passwords]");
    process.exit(2);
  }
  const rows = parseCsv(readFileSync(args.file, "utf8"));
  const header = (rows.shift() ?? []).map((cell) => cell.trim().toLowerCase());
  const col = (name) => header.indexOf(name);
  if (col("username") < 0 || col("name") < 0) {
    console.error("The roster needs a header row with `username` and `name` columns.");
    process.exit(2);
  }
  const students = [];
  const seen = new Set();
  for (const row of rows) {
    const username = (row[col("username")] ?? "").trim().toLowerCase();
    const name = (row[col("name")] ?? "").trim();
    const password = col("password") >= 0 ? (row[col("password")] ?? "").trim() : "";
    if (!/^[a-z0-9][a-z0-9._-]{1,39}$/.test(username)) {
      console.error(`Skipping "${username}": use 2 to 40 lower-case letters, numbers, dots, dashes or underscores.`);
      continue;
    }
    if (seen.has(username)) {
      console.error(`Skipping a second "${username}".`);
      continue;
    }
    if (password && password.length < 8) {
      console.error(`Skipping "${username}": a password needs at least 8 characters.`);
      continue;
    }
    seen.add(username);
    students.push({ username, name: name || username, password });
  }

  console.log(`${students.length} students in ${path.basename(args.file)} for project ${args.project}.`);
  if (!args.yes) {
    for (const student of students) console.log(`  would make ${student.username}  (${student.name})`);
    console.log("Dry run: nothing was made. Add --yes to make these accounts.");
    return;
  }

  const { initializeApp, applicationDefault } = await import("firebase-admin/app");
  const { getAuth } = await import("firebase-admin/auth");
  initializeApp({ credential: applicationDefault(), projectId: args.project });
  const auth = getAuth();
  const logins = [["username", "name", "password", "note"]];
  for (const student of students) {
    const email = `${student.username}@${LOGIN_DOMAIN}`;
    let user = null;
    try {
      user = await auth.getUserByEmail(email);
    } catch (error) {
      if (error?.code !== "auth/user-not-found") throw error;
    }
    if (user && !args.reset) {
      await auth.setCustomUserClaims(user.uid, { ...(user.customClaims ?? {}), student: true });
      logins.push([student.username, student.name, "", "already existed: password unchanged"]);
      console.log(`  kept    ${student.username}`);
      continue;
    }
    const password = student.password || makePassword();
    const existed = user !== null;
    if (user) {
      await auth.updateUser(user.uid, { password, displayName: student.name });
    } else {
      user = await auth.createUser({ email, password, displayName: student.name, emailVerified: false });
    }
    await auth.setCustomUserClaims(user.uid, { ...(user.customClaims ?? {}), student: true });
    logins.push([student.username, student.name, password, existed ? "password reset" : "new"]);
    console.log(`  ${existed ? "reset  " : "made   "} ${student.username}`);
  }
  const out = path.join(path.dirname(args.file), `logins-${args.project}.csv`);
  writeFileSync(out, `${logins.map((line) => line.map(csvCell).join(",")).join("\n")}\n`, { mode: 0o600 });
  console.log(`Logins written to ${out}. Print the cards, then delete or lock away that file.`);
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  main().catch((error) => {
    console.error(error?.message ?? error);
    process.exit(1);
  });
}
