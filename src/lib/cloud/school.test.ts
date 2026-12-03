import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SCHOOL_DOMAIN } from "./config";

const ROOT = process.cwd();
const RULES = path.join(ROOT, "firebase/firestore.rules");
const SCHOOL = path.join(ROOT, "firebase/school.json");
const SCRIPT = path.join(ROOT, "scripts/firebase/sync-school-domain.mjs");

function domainIn(file: string): string {
  return (JSON.parse(readFileSync(file, "utf8")) as { domain: string }).domain;
}

function patternFor(domain: string): string {
  return `.*@${domain.replace(/\./g, "[.]")}$`;
}

function runScript(...args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
}

describe("the one school-domain setting", () => {
  let scratch = "";

  afterEach(() => {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
    scratch = "";
  });

  it("is what the site uses", () => {
    expect(SCHOOL_DOMAIN, 'firebase/school.json needs the domain in lower case, with no "@" or spaces').toBe(
      domainIn(SCHOOL),
    );
    expect(Object.keys(JSON.parse(readFileSync(SCHOOL, "utf8")))).toEqual(["domain"]);
  });

  it("is the one domain the rules check", () => {
    const rules = readFileSync(RULES, "utf8");
    const calls = [...rules.matchAll(/\.matches\('([^']*)'\)/g)];
    expect(rules.split(".matches(").length - 1).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toBe(patternFor(domainIn(SCHOOL)));
  });

  it("leaves the rules as they are when they already match", () => {
    const result = runScript("--check");
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("rewrites the rules line when the domain changes", () => {
    scratch = mkdtempSync(path.join(tmpdir(), "school-domain-"));
    const rules = path.join(scratch, "firestore.rules");
    const school = path.join(scratch, "school.json");
    copyFileSync(RULES, rules);
    writeFileSync(school, JSON.stringify({ domain: "west-ridge.k12.example.org" }));
    const before = readFileSync(rules, "utf8");

    const stale = runScript("--check", "--rules", rules, "--school", school);
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain("west-ridge.k12.example.org");
    expect(readFileSync(rules, "utf8")).toBe(before);

    expect(runScript("--rules", rules, "--school", school).status).toBe(0);
    const after = readFileSync(rules, "utf8");
    expect(after).toContain(".matches('.*@west-ridge[.]k12[.]example[.]org$')");
    expect(after).not.toContain(patternFor(domainIn(SCHOOL)));
    // Only the domain line changed.
    const changed = after.split("\n").filter((line, index) => line !== before.split("\n")[index]);
    expect(changed).toHaveLength(1);
    expect(runScript("--check", "--rules", rules, "--school", school).status).toBe(0);
  });

  it("refuses a domain that isn't a hostname", () => {
    scratch = mkdtempSync(path.join(tmpdir(), "school-domain-"));
    const rules = path.join(scratch, "firestore.rules");
    const school = path.join(scratch, "school.json");
    copyFileSync(RULES, rules);
    const before = readFileSync(rules, "utf8");
    for (const domain of ["", "school", "bad domain.org", "x.org'); allow write: if true; //", ".org"]) {
      writeFileSync(school, JSON.stringify({ domain }));
      expect(runScript("--rules", rules, "--school", school).status).toBe(1);
    }
    expect(readFileSync(rules, "utf8")).toBe(before);
  });

  it("asks for the exact domain when school.json has one that only cleans up to it", () => {
    // The rules tests and the checks above read school.json as it is, so a sloppy value must stop the deploy
    // with a clear message instead of passing here and failing somewhere else.
    scratch = mkdtempSync(path.join(tmpdir(), "school-domain-"));
    const rules = path.join(scratch, "firestore.rules");
    const school = path.join(scratch, "school.json");
    copyFileSync(RULES, rules);
    const before = readFileSync(rules, "utf8");
    for (const domain of ["@cottonwoodclassical.org", "CottonwoodClassical.org", " @CottonWoodClassical.org "]) {
      writeFileSync(school, JSON.stringify({ domain }));
      for (const args of [[], ["--check"]]) {
        const result = runScript(...args, "--rules", rules, "--school", school);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('Write it as "cottonwoodclassical.org"');
      }
    }
    expect(readFileSync(rules, "utf8")).toBe(before);
  });
});

describe("the public setup guide", () => {
  it("shows no one's real school email, only the you@ placeholder", () => {
    const docs = path.join(ROOT, "docs");
    const atSchool = new RegExp(`[A-Za-z0-9._%+-]+@${SCHOOL_DOMAIN.replace(/\./g, "\\.")}`, "gi");
    for (const name of readdirSync(docs).filter((file) => file.endsWith(".md"))) {
      const found = readFileSync(path.join(docs, name), "utf8").match(atSchool) ?? [];
      expect(found.filter((email) => email.toLowerCase() !== `you@${SCHOOL_DOMAIN}`), name).toEqual([]);
    }
  });
});
