import { describe, expect, it } from "vitest";
import { printable } from "./printable";

describe("printable", () => {
  it("drops a PDF's bullet glyph at the end of a heading", () => {
    expect(printable("Organizational Overview ")).toBe("Organizational Overview");
    expect(printable(" Coding audits")).toBe("Coding audits");
  });

  it("shows a bullet between words as the bullet it is", () => {
    expect(printable("Organizational Overview  Description of the organization")).toBe("Organizational Overview • Description of the organization");
    expect(printable("Yes ")).toBe("Yes");
    expect(printable("A  B")).toBe("A B");
  });

  it("reads Calibri's ti and tf ligatures back as letters", () => {
    expect(printable("CerƟfied coding credenƟals on EHR plaƞorms")).toBe("Certified coding credentials on EHR platforms");
    expect(printable("NegoƟate")).toBe("Negotiate");
  });

  it("leaves ordinary words alone", () => {
    const words = "Résumés – 1–5 · Ɵ alone";
    expect(printable(words)).toBe(words);
  });
});
