import { describe, expect, it } from "vitest";
import { trustLine, usualTrust } from "./source-trust";

const of = (...statuses: string[]) => statuses.map((trust_status) => ({ trust_status }));

describe("the expert page says the sources' standing once", () => {
  it("names the status most sources share, or approved when none is shared by most", () => {
    expect(usualTrust(of("imported_unreviewed", "imported_unreviewed", "approved_trusted"))).toBe("imported_unreviewed");
    expect(usualTrust(of("imported_unreviewed", "approved_trusted"))).toBe("approved_trusted");
    expect(usualTrust([])).toBe("approved_trusted");
  });

  it("says it in one neutral line, and nothing when approved is the norm", () => {
    expect(trustLine(of("imported_unreviewed", "imported_unreviewed"))).toBe("None of these sources has been reviewed yet.");
    expect(trustLine(of("imported_unreviewed", "imported_unreviewed", "approved_trusted"))).toBe("Most of these sources have not been reviewed yet.");
    expect(trustLine(of("imported_unreviewed"))).toBe("This source has not been reviewed yet.");
    expect(trustLine(of("imported_unreviewed", "review_needed"))).toBe("None of these sources has been reviewed yet.");
    expect(trustLine(of("stale", "stale"))).toBe("All of these sources are marked “Stale”.");
    expect(trustLine(of("approved_trusted", "imported_unreviewed", "approved_trusted"))).toBeNull();
  });
});
