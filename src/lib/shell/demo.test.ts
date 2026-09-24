import { describe, expect, it } from "vitest";
import { isDemoMode } from "./demo";

describe("isDemoMode", () => {
  it("is on for the laptop and off for a hosted copy", () => {
    expect(isDemoMode({})).toBe(true);
    expect(isDemoMode({ SITE_PASSWORD: "x" })).toBe(false);
  });
  it("follows DEMO_MODE when it is set", () => {
    expect(isDemoMode({ SITE_PASSWORD: "x", DEMO_MODE: "1" })).toBe(true);
    expect(isDemoMode({ DEMO_MODE: "0" })).toBe(false);
  });
});
