import { describe, expect, it } from "vitest";
import { DEFAULT_SECURITY_CONTACT, securityTxt } from "./security-txt";

describe("security.txt (G-24)", () => {
  const now = new Date("2026-10-09T12:00:00Z");
  it("names the advisory form and an expiry half a year out", () => {
    const txt = securityTxt(now, undefined);
    expect(txt).toContain(`Contact: ${DEFAULT_SECURITY_CONTACT}`);
    expect(txt).toContain("Expires: 2027-04-09T00:00:00.000Z");
  });
  it("uses TSI's address when one is set, and ignores anything that isn't a link", () => {
    expect(securityTxt(now, "mailto:security@example.com")).toContain("Contact: mailto:security@example.com");
    expect(securityTxt(now, "javascript:alert(1)")).toContain(`Contact: ${DEFAULT_SECURITY_CONTACT}`);
  });
});
