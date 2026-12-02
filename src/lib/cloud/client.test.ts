import { describe, expect, it } from "vitest";
import { onSchoolDomain, signInMessage } from "./client";
import { SCHOOL_DOMAIN } from "./config";

describe("onSchoolDomain", () => {
  it("accepts only addresses that end in the school domain", () => {
    expect(onSchoolDomain(`Ava.R@${SCHOOL_DOMAIN.toUpperCase()}`, SCHOOL_DOMAIN)).toBe(true);
    expect(onSchoolDomain("ava@gmail.com", SCHOOL_DOMAIN)).toBe(false);
    expect(onSchoolDomain(`ava@not${SCHOOL_DOMAIN}`, SCHOOL_DOMAIN)).toBe(false);
    expect(onSchoolDomain("zed@students.invalid", SCHOOL_DOMAIN)).toBe(false);
    expect(onSchoolDomain("ava@school.org", "")).toBe(false);
  });
});

describe("signInMessage", () => {
  const message = (code: string) => signInMessage({ code });

  it("tells the student what to do for Google sign-in problems", () => {
    expect(message("auth/admin-restricted-operation")).toBe("This site isn't set up for sign-in yet. Tell your teacher.");
    expect(message("auth/operation-not-allowed")).toBe("This site isn't set up for sign-in yet. Tell your teacher.");
    expect(message("auth/user-disabled")).toBe("This account is turned off. Tell your teacher.");
    expect(message("auth/popup-blocked")).toContain("Allow pop-ups");
    expect(message("auth/network-request-failed")).toContain("No internet connection");
  });

  it("never talks about usernames or passwords", () => {
    for (const code of ["auth/invalid-credential", "auth/wrong-password", "auth/user-not-found", "auth/invalid-email"]) {
      expect(message(code)).toBe("Sign-in didn't work. Try again, or tell your teacher.");
    }
    expect(signInMessage(new Error("boom"))).toBe("Sign-in didn't work. Try again, or tell your teacher.");
  });
});
