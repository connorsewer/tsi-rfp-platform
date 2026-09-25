import { describe, expect, it } from "vitest";
import { expertDetail } from "./expert-text";

describe("expertDetail", () => {
  it("drops overlay codes and the superseded row", () => {
    expect(expertDetail('"4,900" is not what the registry says for Employees: registry says 10,000+ (D1 overlay, pending sign-off). It supersedes the registry row, which says 4,900.')).toBe(
      '"4,900" is not what TSI\'s records say for Employees: TSI\'s records say 10,000+.',
    );
  });

  it("drops the approver code on a certification flag and keeps the rule", () => {
    expect(expertDetail('"HITRUST certified" may not be asserted (D3, Budish (Compliance)). TSI doesn\'t hold HITRUST. Leave it out.')).toBe(
      '"HITRUST certified" may not be asserted. TSI doesn\'t hold HITRUST. Leave it out.',
    );
  });

  it("leaves plain details alone", () => {
    expect(expertDetail("No source was frozen for this draft, so nothing supports this commitment.")).toBe("No source was frozen for this draft, so nothing supports this commitment.");
  });
});
