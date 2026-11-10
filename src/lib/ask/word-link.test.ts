import { describe, expect, it } from "vitest";
import { wordCopyOf } from "./word-link";

// The panel draws a Word copy's link only to the routes that serve one, whatever a stored turn says.
describe("a Word copy's link in the panel", () => {
  const copy = (href: string) => ({ ok: true, word_copy: { href, label: "Word copy of the draft", holds: "All 3 questions." } });

  it("is drawn for the Export menu's three copies", () => {
    for (const href of ["/rfps/7f6b8bda-d9e0/export/word", "/rfps/7f6b8bda-d9e0/export/word?copy=approved", "/rfps/7f6b8bda-d9e0/drafting/proposal/file"])
      expect(wordCopyOf(copy(href))).toEqual({ href, label: "Word copy of the draft", holds: "All 3 questions." });
  });

  it("is drawn for one send's gates to a department, as Excel or Word (D-409)", () => {
    const href = "/rfps/7f6b8bda/requirements/gates-export?send=5d1f-01&department=5d1f-02&format=docx";
    expect(wordCopyOf({ ok: true, gates_file: { href, label: "Gates sent to Finance, in Word", holds: "The 1 gate." } })?.href).toBe(href);
    for (const bad of ["/rfps/x/requirements/gates-export?send=a&department=b&format=csv", "/rfps/x/requirements/gates-export?send=a&department=b&format=xlsx&x=1", "/rfps/x/requirements/gates-export"])
      expect(wordCopyOf({ ok: true, gates_file: { href: bad, label: "x", holds: "x" } })).toBeNull();
  });

  it("is never drawn to anywhere else, or from a result that isn't one", () => {
    for (const href of ["https://example.net/export/word", "//example.net/rfps/x/export/word", "/rfps/x/export/word?requirement=1", "/rfps/x/plan", "/rfps/../admin/export/word", "javascript:alert(1)"])
      expect(wordCopyOf(copy(href))).toBeNull();
    expect(wordCopyOf({ ok: false, error: "No." })).toBeNull();
    expect(wordCopyOf(null)).toBeNull();
    expect(wordCopyOf({ ok: true, word_copy: { href: "/rfps/x/export/word", label: 7, holds: "x" } })).toBeNull();
  });
});
