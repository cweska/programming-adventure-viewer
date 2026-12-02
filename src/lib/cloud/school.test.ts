import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    expect(SCHOOL_DOMAIN).toBe(domainIn(SCHOOL));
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
});
