import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LostLetters } from "./file-lists";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }));

const G = "�";

describe("LostLetters (D-311)", () => {
  it("says one word in the singular", () => {
    const html = renderToStaticMarkup(createElement(LostLetters, { lost: { words: [{ page: 4, word: `sta${G}ng` }], more: 0 } }));
    expect(html).toContain("1 word has a letter Signet could not read");
    expect(html).toContain("page 4: ");
    expect(html).not.toContain("more word");
  });

  it("says many words in the plural, counts the rest, and says what to do under the list", () => {
    const words = Array.from({ length: 10 }, (_, i) => ({ page: i + 1, word: `W${i}${G}xx` }));
    const html = renderToStaticMarkup(createElement(LostLetters, { lost: { words, more: 4 } }));
    expect(html).toContain("14 words have letters Signet could not read");
    expect(html).toContain("<li>and 4 more words</li>");
    expect(html).toMatch(/<\/ul><p[^>]*>Check these words against the page\. In the rows, the missing letters show as �\.<\/p>/);
    expect(renderToStaticMarkup(createElement(LostLetters, { lost: { words, more: 1 } }))).toContain("and 1 more word<");
  });
});
