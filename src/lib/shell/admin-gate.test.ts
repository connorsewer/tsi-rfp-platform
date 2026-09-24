import { describe, expect, it } from "vitest";
import { adminGateOn, adminToken, passwordMatches, tokenMatches } from "./admin-gate";

describe("admin gate", () => {
  it("is off without ADMIN_PASSWORD, so every edit goes ahead", () => {
    expect(adminGateOn("")).toBe(false);
    expect(tokenMatches(undefined, "")).toBe(true);
    expect(passwordMatches("anything", "")).toBe(true);
  });

  it("takes the right password and refuses a wrong or missing one", () => {
    expect(passwordMatches("correct horse battery", "correct horse battery")).toBe(true);
    expect(passwordMatches("correct horse", "correct horse battery")).toBe(false);
    expect(tokenMatches(undefined, "correct horse battery")).toBe(false);
  });

  it("keeps the password out of the cookie, and a changed password retires old cookies", () => {
    const token = adminToken("first password");
    expect(token).not.toContain("first");
    expect(tokenMatches(token, "first password")).toBe(true);
    expect(tokenMatches(token, "second password")).toBe(false);
  });
});
