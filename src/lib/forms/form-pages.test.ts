import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { cutFormPages } from "./form-pages";

async function rfpWithForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 6; i++) doc.addPage([612, 792]).drawText(`Page ${i + 1}`, { x: 50, y: 740 });
  const form = doc.getForm();
  form.createTextField("vendor_name").addToPage(doc.getPage(2), { x: 50, y: 600, width: 200, height: 20 });
  form.createTextField("signed_on").addToPage(doc.getPage(3), { x: 50, y: 600, width: 200, height: 20 });
  form.createCheckBox("certify").addToPage(doc.getPage(3), { x: 50, y: 500, width: 15, height: 15 });
  form.createTextField("other_form").addToPage(doc.getPage(5), { x: 50, y: 600, width: 200, height: 20 });
  return doc.save();
}

describe("cutFormPages", () => {
  it("keeps the fill-in boxes on the pages it cuts, and only those", async () => {
    const cut = await cutFormPages(await rfpWithForm(), 3, 4);
    expect(cut?.fields).toBe(3);
    const doc = await PDFDocument.load(cut!.bytes);
    expect(doc.getPageCount()).toBe(2);
    expect(doc.getForm().getFields().map((f) => f.getName()).sort()).toEqual(["certify", "signed_on", "vendor_name"]);
    // An expert can fill them in, and the file reads back what they typed.
    doc.getForm().getTextField("vendor_name").setText("TSI");
    doc.getForm().getCheckBox("certify").check();
    const back = await PDFDocument.load(await doc.save());
    expect(back.getForm().getTextField("vendor_name").getText()).toBe("TSI");
    expect(back.getForm().getCheckBox("certify").isChecked()).toBe(true);
  });

  it("cuts pages with no boxes too", async () => {
    const cut = await cutFormPages(await rfpWithForm(), 1, 2);
    expect(cut?.fields).toBe(0);
    expect((await PDFDocument.load(cut!.bytes)).getPageCount()).toBe(2);
  });

  it("gives null for pages the file does not have, or a file that is not a PDF", async () => {
    expect(await cutFormPages(await rfpWithForm(), 5, 9)).toBeNull();
    expect(await cutFormPages(await rfpWithForm(), 0, 1)).toBeNull();
    expect(await cutFormPages(new TextEncoder().encode("not a pdf"), 1, 1)).toBeNull();
  });
});
