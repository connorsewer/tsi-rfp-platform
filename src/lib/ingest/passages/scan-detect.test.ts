import { describe, expect, it } from "vitest";
import { badShare, classifyPage, type PageSignals } from "./scan-detect";

const none: PageSignals = { text_ops: 0, invisible_ops: 0, images: 0, image_cover: 0 };
const picture: PageSignals = { ...none, images: 1, image_cover: 1 };
const run = (str: string, font = "Liberation-Sans") => ({ str, font });
const words = "The Contractor shall provide the services described in this invitation to negotiate, at the prices stated.";

describe("which pages are scans (parsing step 4)", () => {
  it("reads a page of real text as text", () => {
    expect(classifyPage({ ...none, text_ops: 12 }, [run(words)])).toBe("text");
  });

  it("calls a page with a picture and no text a scan, and an empty page blank", () => {
    expect(classifyPage(picture, [])).toBe("image_only");
    expect(classifyPage(none, [])).toBe("blank");
  });

  it("treats a stamp over a big picture as a scan with a stamp, but a short page with no picture as text", () => {
    expect(classifyPage({ ...picture, text_ops: 1 }, [run("EXHIBIT 7 - 000123")])).toBe("stamped");
    expect(classifyPage({ ...none, text_ops: 1 }, [run("Page 3 of 20")])).toBe("text");
    // A small picture (a logo) beside a short line is not a scan.
    expect(classifyPage({ ...none, text_ops: 1, images: 1, image_cover: 0.05 }, [run("Page 3 of 20")])).toBe("text");
  });

  it("calls a text layer that isn't words gibberish, and never a pricing table", () => {
    const junk = "��\u0001\u0002�� abc def ".repeat(6);
    expect(badShare(junk)).toBeGreaterThan(0.3);
    expect(classifyPage({ ...picture, text_ops: 4 }, [run(junk)])).toBe("gibberish");
    const pricing = "Item 1 $12,400.00 | 2 $3,150.00 | 3 $98,000.00 | 4 100% | 5 15.5% | 6 $7.25/hr | 7 10,000 units @ $0.35 ".repeat(3);
    expect(badShare(pricing)).toBe(0);
    expect(classifyPage({ ...none, text_ops: 4 }, [run(pricing)])).toBe("text");
  });

  it("keeps a scan's own hidden text layer as the words, marked as a scan's", () => {
    expect(classifyPage({ ...picture, text_ops: 10, invisible_ops: 10 }, [run(words)])).toBe("layer_scan");
    expect(classifyPage({ ...picture, text_ops: 10, invisible_ops: 2 }, [run(words)])).toBe("text");
    expect(classifyPage({ ...picture, text_ops: 10 }, [run(words, "GlyphLessFont")])).toBe("layer_scan");
    expect(classifyPage({ ...picture, text_ops: 10 }, [run(words, "ABBYY-Sans")])).toBe("layer_scan");
    // An ordinary Adobe font is not an OCR font.
    expect(classifyPage({ ...none, text_ops: 10 }, [run(words, "AdobeGaramondPro")])).toBe("text");
  });
});
