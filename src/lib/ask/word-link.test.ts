import { describe, expect, it } from "vitest";
import { wordCopyOf } from "./word-link";

// S2d-2: the panel draws a Word copy's link only to the routes that serve one, whatever a stored turn says.
describe("a Word copy's link in the panel", () => {
  const copy = (href: string) => ({ ok: true, word_copy: { href, label: "Word copy of the draft", holds: "All 3 questions." } });

  it("is drawn for the Export menu's three copies", () => {
    for (const href of ["/rfps/7f6b8bda-d9e0/export/word", "/rfps/7f6b8bda-d9e0/export/word?copy=approved", "/rfps/7f6b8bda-d9e0/drafting/proposal/file"])
      expect(wordCopyOf(copy(href))).toEqual({ href, label: "Word copy of the draft", holds: "All 3 questions." });
  });

  it("is never drawn to anywhere else, or from a result that isn't one", () => {
    for (const href of ["https://example.net/export/word", "//example.net/rfps/x/export/word", "/rfps/x/export/word?requirement=1", "/rfps/x/plan", "/rfps/../admin/export/word", "javascript:alert(1)"])
      expect(wordCopyOf(copy(href))).toBeNull();
    expect(wordCopyOf({ ok: false, error: "No." })).toBeNull();
    expect(wordCopyOf(null)).toBeNull();
    expect(wordCopyOf({ ok: true, word_copy: { href: "/rfps/x/export/word", label: 7, holds: "x" } })).toBeNull();
  });
});
