import { describe, expect, it } from "vitest";
import { copyAnswer, fillIns, splitFillIns } from "./copy-answer";

describe("copying an answer (audit L-12)", () => {
  it("copies the words without formatting marks and says how it may be used", () => {
    const c = copyAnswer({ body: "**TSI** serves [ClientName] from *three* sites.", trust_status: "approved_with_conditions", conditions: "Canada only." });
    expect(c.text).toBe("TSI serves [ClientName] from three sites.");
    expect(c.notice).toBe("Copied. Approved with conditions.");
    expect(c.detail).toBe("Use only if: Canada only. Fill in [ClientName].");
  });

  it("names the blanks and warns on an entry nobody approved", () => {
    const c = copyAnswer({ body: "Reports go out by [insert month]. We have XXX staff.", trust_status: "imported_unreviewed", conditions: null });
    expect(c.notice).toContain("Not reviewed yet");
    expect(c.detail).toBe("Fill in 2 places: [insert month], XXX.");
    expect(copyAnswer({ body: "Plain.", trust_status: "approved_trusted", conditions: null }).detail).toBeNull();
  });

  it("finds and splits the places to fill in", () => {
    expect(fillIns("For [ClientName], by [insert date].")).toEqual(["[ClientName]", "[insert date]"]);
    expect(splitFillIns("For [ClientName], soon.")).toEqual(["For ", { fill: "[ClientName]" }, ", soon."]);
    expect(splitFillIns("Nothing to fill.")).toEqual(["Nothing to fill."]);
  });
});
