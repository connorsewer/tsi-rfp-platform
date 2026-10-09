import { describe, expect, it } from "vitest";
import { runningVersion, versionLine } from "./version";

describe("running version (G-02b)", () => {
  it("names the commit, branch and its title from Railway's variables", () => {
    const v = runningVersion({ RAILWAY_GIT_COMMIT_SHA: "03d93ede35388bb1fef22ad253ada233f5761294", RAILWAY_GIT_BRANCH: "production", RAILWAY_GIT_COMMIT_MESSAGE: "Hardening G-04 (#395)\n\nbody" });
    expect(versionLine(v)).toBe("Running commit 03d93ed from production: Hardening G-04 (#395).");
  });
  it("says a laptop runs a local checkout, and ignores a malformed sha", () => {
    expect(versionLine(runningVersion({}))).toBe("Running from a local checkout.");
    expect(runningVersion({ RAILWAY_GIT_COMMIT_SHA: "<script>" })).toBeNull();
  });
});
