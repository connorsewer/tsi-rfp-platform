import { describe, expect, it } from "vitest";
import { longCopy, longCopyCounts, sentences } from "./one-sentence";
import { ONE_SENTENCE_LEFT } from "./one-sentence-left";

/** D-373: a dialog's description and an empty state say one sentence; the ones left only count down. */
describe("one sentence", () => {
  const counts = longCopyCounts();

  it("adds no description or empty state over one sentence", () => {
    const more = [...counts]
      .filter(([key, c]) => c.n > (ONE_SENTENCE_LEFT[key] ?? 0))
      .map(([key, c]) => `${key.slice(0, key.lastIndexOf(":"))}:${c.lines.join(",")}: ${c.words.map((w) => `“${w}”`).join(" ")}. Say it in one sentence, or fix the layout (a placeholder, a better button name, an InfoTip).`);
    expect(more).toEqual([]);
  });

  it("lowers one-sentence-left.ts when one is made shorter", () => {
    const fewer = Object.entries(ONE_SENTENCE_LEFT)
      .filter(([key, n]) => (counts.get(key)?.n ?? 0) < n)
      .map(([key, n]) => `${key}: ${n} → ${counts.get(key)?.n ?? 0}`);
    expect(fewer).toEqual([]);
  });

  it("counts sentences as a person reads them", () => {
    expect(sentences("Nothing waiting.")).toBe(1);
    expect(sentences("Nothing waiting")).toBe(1);
    expect(sentences("It leaves the list. The entries stay.")).toBe(2);
    expect(sentences("Save them as .eml files, like v1.2, e.g. the one you have…")).toBe(1);
    expect(sentences("Is it “done.” Then go.")).toBe(2);
    expect(sentences("§. §")).toBe(0);
    expect(sentences("§ is erased for everyone.")).toBe(1);
  });

  it("reads descriptions and empty states, and the longer side of a condition", () => {
    const code = [
      "<DialogDescription>It leaves the list.</DialogDescription>",
      "<AlertDialogDescription>{n} go. {gone ? \"They stay.\" : null}</AlertDialogDescription>",
      '<EmptyState title="No files yet" body="Add the RFP\'s files." />',
      '<EmptyState title="No files yet." body={ok ? "Add one." : "Ask a writer."} />',
      '<EmptyState title="Nothing to fix." />',
      "<SheetDescription>One.{\" \"}<TextLink href=\"/x\">Two</TextLink>.</SheetDescription>",
    ].join("\n");
    expect(longCopy(code).map((h) => [h.part, h.line, h.n])).toEqual([
      ["AlertDialogDescription", 2, 2],
      // The title is a sentence of its own, so a title and a body are two.
      ["EmptyState", 3, 2],
      ["EmptyState", 4, 2],
      ["SheetDescription", 6, 2],
    ]);
  });
});
