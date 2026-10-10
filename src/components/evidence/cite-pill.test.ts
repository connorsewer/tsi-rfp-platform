import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CitePill } from "./cite-pill";

describe("CitePill (design audit IX-05)", () => {
  it("draws an inert pill as a span with its words, never a disabled button", () => {
    const html = renderToStaticMarkup(createElement(CitePill, { label: "Healthcare RFP 2024", inert: true } as ComponentProps<typeof CitePill>, "2"));
    expect(html).not.toContain("<button");
    expect(html).not.toContain("disabled");
    // selection-bar.tsx strips [data-cite] from copied text, so the inert pill keeps the mark.
    expect(html).toMatch(/^<span data-cite=""/);
    expect(html).toContain('<span aria-hidden="true">2</span>');
    expect(html).toContain('<span class="sr-only">Healthcare RFP 2024</span>');
  });

  it("keeps a pressable pill a button named by its label", () => {
    const html = renderToStaticMarkup(createElement(CitePill, { label: "Source 2", pressed: true, onPress: () => {} } as ComponentProps<typeof CitePill>, "2"));
    expect(html).toContain("<button");
    expect(html).toContain('aria-label="Source 2"');
    expect(html).toContain('aria-pressed="true"');
  });
});
