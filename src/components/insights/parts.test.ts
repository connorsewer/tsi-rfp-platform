import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BarRow } from "./parts";

const row = (props: Partial<ComponentProps<typeof BarRow>>) =>
  renderToStaticMarkup(createElement(BarRow, { label: "Triage", value: "3", segments: [{ value: 3 }], max: 3, ...props } as ComponentProps<typeof BarRow>));

describe("BarRow", () => {
  it("a row that says its sentence in ariaLabel is not read again from the tooltip", () => {
    const html = row({ href: "/rfps?stage=triage", ariaLabel: "Triage: 3 RFPs. Open them", title: "Triage: 3 RFPs" });
    expect(html).toContain('aria-label="Triage: 3 RFPs. Open them"');
    expect(html).not.toContain("sr-only");
  });

  it("a title that only repeats the label is not read twice", () => {
    expect(row({ title: "Triage" })).not.toContain("sr-only");
  });

  it("a title that adds words to a row with no ariaLabel is still read", () => {
    expect(row({ label: "Writing", title: "Writing: Neil, Joanna" })).toContain('<span class="sr-only"> (Writing: Neil, Joanna)</span>');
  });
});
