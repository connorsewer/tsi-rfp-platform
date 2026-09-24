import { describe, expect, it } from "vitest";
import { pathInside, safeFileName } from "./file-name";

describe("safeFileName", () => {
  it("keeps an ordinary name exactly (BR-007)", () => {
    expect(safeFileName("Appendix E - Pricing (rev 2).xlsx")).toBe("Appendix E - Pricing (rev 2).xlsx");
  });

  it("drops any directory part a crafted post sends", () => {
    expect(safeFileName("../../../TRAVERSAL.txt")).toBe("TRAVERSAL.txt");
    expect(safeFileName("..\\..\\x.pdf")).toBe("x.pdf");
    expect(safeFileName("/etc/passwd")).toBe("passwd");
  });

  it("never returns an empty name, a dot or a control character", () => {
    expect(safeFileName("..")).toBe("upload");
    expect(safeFileName("a/")).toBe("upload");
    expect(safeFileName("bad\u0000name.pdf")).toBe("badname.pdf");
  });
});

describe("pathInside", () => {
  it("joins a name inside the folder and refuses one outside it", () => {
    expect(pathInside("data/intake/1", "a.pdf")).toBe("data/intake/1/a.pdf");
    expect(() => pathInside("data/intake/1", "../../x")).toThrow();
  });
});
