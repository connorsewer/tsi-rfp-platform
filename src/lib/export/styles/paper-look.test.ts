import { describe, expect, it } from "vitest";
import { PARAGRAPH_STYLES } from "@/lib/text/rich";
import { onWhite, paperLook, templateColour } from "./paper-look";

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
});
