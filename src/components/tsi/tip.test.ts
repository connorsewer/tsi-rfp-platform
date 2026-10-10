import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TableHead } from "@/components/ui/table";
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

  it("describes leaves a real column header named by its visible word (facts registry Owner)", () => {
    const html = renderToStaticMarkup(
      createElement(Tip, { describes: true, text: "Who keeps the fact true, and when they last said it holds" } as ComponentProps<typeof Tip>, createElement(TableHead, null, "Owner")),
    );
    const th = /<th[^>]*>([\s\S]*)<\/th>/.exec(html)?.[1] ?? "";
    // The header's name from content: everything inside it that a screen reader isn't told to skip.
    const name = th.replace(/<span[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/span>/g, "").replace(/<[^>]+>/g, "").trim();
    expect(name).toBe("Owner");
    expect(html).toMatch(/<th[^>]*aria-describedby="[^"]+"/);
  });
});
