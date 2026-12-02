/**
 * Copies the school domain from firebase/school.json into the one domain line of firebase/firestore.rules, so the
 * site and the rules can't disagree. `firebase deploy` runs it first (predeploy in firebase.json), and so do the
 * rules tests (pretest). Plain Node, no packages.
 *
 *   node scripts/firebase/sync-school-domain.mjs           rewrite the rules line if the domain changed
 *   node scripts/firebase/sync-school-domain.mjs --check   only check: exit 1 if the rules are out of date
 *   --rules <path> --school <path>                          work on other copies of the two files (used by tests)
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// From this file, not the working folder: firebase-tools and the rules tests run it from different places.
const root = fileURLToPath(new URL("../../", import.meta.url));
const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
// The domain line in the rules, e.g. .matches('.*@cottonwoodclassical[.]org$')
const DOMAIN_LINE = /\.matches\('\.\*@[^']*'\)/g;

function fail(message) {
  console.error(`sync-school-domain: ${message}`);
  process.exit(1);
}

function shown(file) {
  const relative = path.relative(root, file);
  return relative.startsWith("..") || path.isAbsolute(relative) ? file : relative;
}

function readOptions(args) {
  const options = {
    check: false,
    rules: path.join(root, "firebase", "firestore.rules"),
    school: path.join(root, "firebase", "school.json"),
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--check") {
      options.check = true;
    } else if (arg === "--rules" || arg === "--school") {
      const value = args[index + 1];
      if (!value || value.startsWith("--")) fail(`${arg} needs a file path after it.`);
      options[arg.slice(2)] = path.resolve(value);
      index += 1;
    } else {
      fail(`unknown option "${arg}". Use --check, --rules <path> or --school <path>.`);
    }
  }
  return options;
}

function readText(file) {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    fail(`couldn't read ${shown(file)}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function readDomain(file) {
  let data = null;
  try {
    data = JSON.parse(readText(file));
  } catch {
    fail(`${shown(file)} isn't valid JSON.`);
  }
  const raw = data && typeof data === "object" ? data.domain : undefined;
  const domain = typeof raw === "string" ? raw.trim().toLowerCase().replace(/^@/, "") : "";
  if (domain.length > 253 || !HOSTNAME.test(domain)) {
    fail(`${shown(file)} needs "domain" set to the school's Google domain, like "cottonwoodclassical.org".`);
  }
  // The rules tests and school.test.ts read the file as it is, so it must hold the exact domain, not just one
  // that cleans up to it.
  if (raw !== domain) {
    fail(
      `${shown(file)} has "domain": ${JSON.stringify(raw)}. ` +
        `Write it as "${domain}": lower case, no "@" or spaces.`,
    );
  }
  return domain;
}

const options = readOptions(process.argv.slice(2));
const domain = readDomain(options.school);
const line = `.matches('.*@${domain.replace(/\./g, "[.]")}$')`;
const rules = readText(options.rules);
const found = rules.match(DOMAIN_LINE) ?? [];
if (found.length !== 1) {
  fail(`${shown(options.rules)} should have exactly one .matches('.*@...') line, but it has ${found.length}.`);
}
// A function, so the "$" in the line is never read as a replacement pattern.
const next = rules.replace(DOMAIN_LINE, () => line);

if (next === rules) {
  console.log(`${shown(options.rules)} already uses the school domain ${domain}.`);
} else if (options.check) {
  fail(
    `${shown(options.rules)} doesn't use the school domain in ${shown(options.school)} (${domain}). ` +
      "Run: node scripts/firebase/sync-school-domain.mjs",
  );
} else {
  writeFileSync(options.rules, next);
  console.log(`Set the school domain in ${shown(options.rules)} to ${domain}.`);
}
