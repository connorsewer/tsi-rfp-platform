import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TextLink } from "./text-link";

describe("TextLink (design audit B10, axe link-in-text-block)", () => {
  it("underlines on hover standing alone and at rest inside a sentence", () => {
    const alone = renderToStaticMarkup(createElement(TextLink, { href: "/rfps" }, "RFPs"));
    expect(alone).toContain("hover:underline");
    expect(alone).not.toContain("prose-link");
    const inline = renderToStaticMarkup(createElement(TextLink, { href: "/rfps", inline: true }, "RFPs"));
    expect(inline).toContain("prose-link");
    expect(inline).toContain("focus-visible:focus-ring");
    expect(inline).not.toContain("inline=");
  });
});
