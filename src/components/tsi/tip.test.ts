import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Tip } from "./tip";

describe("Tip", () => {
  it("plain puts its words inside the element for a screen reader", () => {
    const html = renderToStaticMarkup(createElement(Tip, { plain: true, text: "Who keeps it true" } as ComponentProps<typeof Tip>, createElement("th", null, "Owner")));
    expect(html).toContain('<span class="sr-only"> (Who keeps it true)</span>');
  });

  it("describes keeps the element's name to its own words and makes the tip its description (B17 part two)", () => {
    const html = renderToStaticMarkup(createElement(Tip, { describes: true, text: "Who keeps it true" } as ComponentProps<typeof Tip>, createElement("th", null, "Owner")));
    const id = /aria-describedby="([^"]+)"/.exec(html)?.[1];
    expect(id).toBeTruthy();
    // aria-hidden keeps the words out of the name from content; aria-describedby still reads them.
    expect(html).toContain(`<span id="${id}" aria-hidden="true" class="sr-only">Who keeps it true</span>`);
    expect(html).not.toContain("(Who keeps it true)");
  });
});
