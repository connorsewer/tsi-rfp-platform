import { describe, expect, it } from "vitest";
import { sectionOf } from "./back-to-section";

describe("sectionOf", () => {
  it("names the section a dead address sits in, Today when none", () => {
    expect(sectionOf("/rfps/nope/plan")).toEqual({ href: "/rfps", name: "RFPs" });
    expect(sectionOf("/content/abc")).toEqual({ href: "/content", name: "Library" });
    expect(sectionOf("/settings/system/cases")).toEqual({ href: "/settings", name: "Settings" });
    expect(sectionOf("/nowhere")).toEqual({ href: "/today", name: "Today" });
    expect(sectionOf("/rfpsx")).toEqual({ href: "/today", name: "Today" });
  });
});
