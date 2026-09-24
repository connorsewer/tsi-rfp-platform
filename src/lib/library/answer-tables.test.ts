import { describe, expect, it } from "vitest";
import { withTables } from "./answer-tables";

describe("withTables", () => {
  it("shows runs of pipe rows as a table and leaves prose and single pipes alone", () => {
    const text = "TSI Offices\nWe operate 20 locations.\nFacility | Address\nAugusta, GA | 1040 Stevens Creek Road\nDallas | 4099 McEwen Road\nA note | on its own\n\nThe end.";
    expect(withTables(text)).toEqual([
      "TSI Offices\nWe operate 20 locations.",
      [
        ["Facility", "Address"],
        ["Augusta, GA", "1040 Stevens Creek Road"],
        ["Dallas", "4099 McEwen Road"],
        ["A note", "on its own"],
      ],
      "\nThe end.",
    ]);
    expect(withTables("Yes | No")).toEqual(["Yes | No"]);
  });

  it("keeps a row whose last cell is empty, as a merged header leaves it (D-055)", () => {
    expect(withTables("Type | Limits | \nGL | Each | $1M\nAuto | Combined |")).toEqual([
      [
        ["Type", "Limits", ""],
        ["GL", "Each", "$1M"],
        ["Auto", "Combined", ""],
      ],
    ]);
  });
});
