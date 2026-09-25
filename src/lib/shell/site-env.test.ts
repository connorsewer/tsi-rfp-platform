import { describe, expect, it } from "vitest";
import { isStagingCopy } from "./site-env";

describe("isStagingCopy", () => {
  it("is off on a laptop and on the live site", () => {
    expect(isStagingCopy({})).toBe(false);
    expect(isStagingCopy({ RAILWAY_ENVIRONMENT_NAME: "production" })).toBe(false);
    expect(isStagingCopy({ RAILWAY_ENVIRONMENT_NAME: " Production " })).toBe(false);
  });
  it("is on for staging and PR copies", () => {
    expect(isStagingCopy({ RAILWAY_ENVIRONMENT_NAME: "staging" })).toBe(true);
    expect(isStagingCopy({ RAILWAY_ENVIRONMENT_NAME: "tsi-rfp-platform-pr-12" })).toBe(true);
  });
});
