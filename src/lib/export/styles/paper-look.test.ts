import { describe, expect, it } from "vitest";
import { PARAGRAPH_STYLES } from "@/lib/text/rich";
import { onWhite, paperLook, templateColour, wordStyleColours } from "./paper-look";

describe("the As in Word paper draws each offered style as Word prints it (D-653)", () => {
  it("has a look for every offered style, each readable on the white paper (D-261)", () => {
    for (const p of PARAGRAPH_STYLES) {
      const look = paperLook(p.word);
      expect(look, p.id).not.toBeNull();
      expect(onWhite(look!.color.slice(1)), p.id).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("takes sizes, weights, capitals and spacing from the Style Template", () => {
    expect(paperLook("TSIBodyText")).toMatchObject({ fontSize: "13.5px", fontWeight: 400 });
    expect(paperLook("TSIHeading1")).toMatchObject({ fontSize: "16.2px", fontWeight: 900 });
    expect(paperLook("TSIHeading2")).toMatchObject({ fontWeight: 600 });
    expect(paperLook("TSIEyebrowBlue")).toMatchObject({ fontWeight: 700, textTransform: "uppercase" });
    expect(paperLook("DebtNextEyebrowBlue")).toMatchObject({ fontVariantCaps: "small-caps", textTransform: "none" });
    expect(paperLook("TSILead")).toMatchObject({ fontSize: "16.2px", color: "#001E41", marginBottom: "13.5px" });
  });

  it("draws in the document's own font, its smallest size raising smaller text only (D-575)", () => {
    const arial = { font: "Arial", size_pt: 12 };
    expect(paperLook("TSIBodyText", arial)).toMatchObject({ fontSize: "16.2px" });
    expect(paperLook("TSIBodyText", arial)?.fontFamily).toMatch(/^"Arial"/);
    expect(paperLook("TSIKPINumber", arial)).toMatchObject({ fontSize: "35.1px" });
  });

  it("knows no style the catalog does not have", () => {
    expect(paperLook("NotAStyle")).toBeNull();
    expect(templateColour("NotAStyle")).toBeNull();
  });

  it("keeps the template's own colour for the dark Style menu, while the paper deepens a light one", () => {
    expect(templateColour("DebtNextEyebrowLightBlue")).toBe("#AECBF7");
    expect(paperLook("DebtNextEyebrowLightBlue")?.color).not.toBe("#AECBF7");
  });

  it("keeps Dark blue near the text colour and Light blue the brighter one in the dark theme, both readable", () => {
    const dark = wordStyleColours("TSICharacterStyleDarkBlue"), light = wordStyleColours("TSICharacterStyleLightBlue");
    const lum = (hex: string) => 1.05 / onWhite(hex.slice(1)) - 0.05;
    const onDark = (hex: string) => (lum(hex) + 0.05) / (lum("#1C2027") + 0.05);
    expect(onDark(dark.dark)).toBeGreaterThanOrEqual(9);
    expect(onDark(light.dark)).toBeGreaterThanOrEqual(4.5);
    expect(onDark(light.dark)).toBeLessThan(onDark(dark.dark) - 2);
    const [r, , b] = [1, 3, 5].map((i) => Number.parseInt(dark.dark.slice(i, i + 2), 16));
    expect(b).toBeGreaterThan(r + 60);
    expect({ dark: dark.light, light: light.light }).toEqual({ dark: "#001E41", light: "#3576C1" });
  });
});
