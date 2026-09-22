import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { policyEntries } from "@/config/policy";
import { ConfidenceBand, bandFor } from "./confidence-band";
import { PolicyTable } from "./policy-table";

describe("bandFor", () => {
  it("uses the documented thresholds", () => {
    expect(bandFor(0)).toBe("low");
    expect(bandFor(0.59)).toBe("low");
    expect(bandFor(0.6)).toBe("medium");
    expect(bandFor(0.79)).toBe("medium");
    expect(bandFor(0.8)).toBe("high");
    expect(bandFor(1)).toBe("high");
  });
});

describe("ConfidenceBand", () => {
  it("always shows the band next to the raw value", () => {
    const html = renderToStaticMarkup(createElement(ConfidenceBand, { value: 0.72 }));
    expect(html).toContain("Medium");
    expect(html).toContain("0.72");
  });

  it("says so when there is no score instead of showing a bare zero", () => {
    expect(renderToStaticMarkup(createElement(ConfidenceBand, { value: null }))).toContain("Not scored");
  });
});

describe("PolicyTable", () => {
  it("renders every policy entry with a pending approval chip", () => {
    const rows = policyEntries();
    const html = renderToStaticMarkup(createElement(PolicyTable, { rows }));
    for (const { path, entry } of rows) {
      expect(html).toContain(path);
      expect(html).toContain(entry.approver);
    }
    const chips = html.match(/Pending approval/g) ?? [];
    expect(chips).toHaveLength(rows.length);
  });
});
