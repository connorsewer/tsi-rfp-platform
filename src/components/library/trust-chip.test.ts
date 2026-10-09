import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { TrustChip } from "./trust-chip";

describe("TrustChip (design audit B14)", () => {
  it("keeps unreviewed quiet words and marks every other state with the chip", () => {
    const quiet = renderToStaticMarkup(createElement(TrustChip, { status: "imported_unreviewed" }));
    expect(quiet).toContain("Unreviewed");
    expect(quiet).toContain("text-tertiary");
    expect(quiet).not.toContain("data-family");
    const chip = renderToStaticMarkup(createElement(TrustChip, { status: "approved_trusted", by: "Nikki Parker" }));
    expect(chip).toContain("data-family");
    expect(chip).toContain("Nikki Parker");
  });
});

describe("ConfidenceMeter in a table cell (design audit B14)", () => {
  it("says the band word without the score", () => {
    expect(renderToStaticMarkup(createElement(ConfidenceMeter, { value: 0.85, score: false }))).not.toContain("0.85");
    expect(renderToStaticMarkup(createElement(ConfidenceMeter, { value: 0.85 }))).toContain("0.85");
    expect(renderToStaticMarkup(createElement(ConfidenceMeter, { value: 0.85, score: false }))).toContain("High");
  });
});
