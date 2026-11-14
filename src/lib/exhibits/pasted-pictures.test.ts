import { describe, expect, it } from "vitest";
import { missedLine, pastedPictures } from "./pasted-pictures";

const png = (name = "image.png") => new File([new Uint8Array([1])], name, { type: "image/png" });

// D-459: one picture alone goes in; pictures that came with words are counted, never dropped silently.
describe("a paste into the answer editor", () => {
  it("takes one copied picture, which comes with no words", () => {
    expect(pastedPictures({ files: [png()], html: "", text: "" })).toMatchObject({ files: [expect.any(File)], missed: 0 });
    expect(pastedPictures({ files: [png()], html: '<meta charset="utf-8"><img src="blob:x">', text: "" }).files).toHaveLength(1);
  });

  it("counts Word's pictures that came with words, and takes none of them", () => {
    const html = '<p class="MsoNormal">Words.</p><!--[if gte vml 1]><v:shape><img src="x"></v:shape><![endif]--><img src="file:///C:/a.png"><p>More.</p><img src="file:///C:/b.png">';
    expect(pastedPictures({ files: [png()], html, text: "Words.\\nMore." })).toEqual({ files: [], missed: 2 });
  });

  it("leaves words alone, and a file that is not a picture", () => {
    expect(pastedPictures({ files: [], html: "<p>Words.</p>", text: "Words." })).toEqual({ files: [], missed: 0 });
    expect(pastedPictures({ files: [new File(["x"], "a.pdf", { type: "application/pdf" })], html: "", text: "" })).toEqual({ files: [], missed: 0 });
  });

  it("says one picture and several in plain words", () => {
    expect(missedLine(1)).toBe("1 picture did not come in. Use Picture to add it.");
    expect(missedLine(2)).toBe("2 pictures did not come in. Use Picture to add them.");
  });
});
