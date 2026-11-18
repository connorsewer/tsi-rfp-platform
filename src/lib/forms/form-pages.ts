import { PDFArray, PDFDict, PDFDocument, PDFName, PDFObjectCopier, PDFRef } from "pdf-lib";

/**
 * D-412. A form's own pages, cut from the RFP's PDF, with its fill-in boxes kept, so the expert fills
 * in only the form. Copying pages carries each box's widget but not the form's list of fields, so the
 * fields the copied widgets belong to are listed again on the new file, with the RFP's default font
 * and look. A PDF that cannot be cut (damaged, encrypted, or a form built the older XFA way) gives
 * null, and the expert gets the whole file with the pages named instead.
 */
export async function cutFormPages(bytes: Uint8Array, from_page: number, to_page: number): Promise<{ bytes: Uint8Array; fields: number } | null> {
  try {
    const src = await PDFDocument.load(bytes);
    const total = src.getPageCount();
    if (from_page < 1 || to_page < from_page || to_page > total) return null;
    const srcForm = src.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
    // An XFA form keeps its boxes outside the pages: cutting would lose them.
    if (srcForm?.has(PDFName.of("XFA"))) return null;
    const out = await PDFDocument.create();
    const pages = await out.copyPages(
      src,
      Array.from({ length: to_page - from_page + 1 }, (_, i) => from_page - 1 + i),
    );
    for (const p of pages) out.addPage(p);
    const fields: PDFRef[] = [];
    const seen = new Set<string>();
    for (const page of out.getPages()) {
      const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
      if (!annots) continue;
      for (let i = 0; i < annots.size(); i++) {
        const ref = annots.get(i);
        if (!(ref instanceof PDFRef)) continue;
        const widget = out.context.lookupMaybe(ref, PDFDict);
        if (widget?.get(PDFName.of("Subtype"))?.toString() !== "/Widget") continue;
        // The field is the widget's topmost parent; a box with no parent is its own field.
        let top = ref;
        let dict = widget;
        for (let parent = dict.get(PDFName.of("Parent")); parent instanceof PDFRef; parent = dict.get(PDFName.of("Parent"))) {
          const next = out.context.lookupMaybe(parent, PDFDict);
          if (!next) break;
          top = parent;
          dict = next;
        }
        if (!seen.has(top.toString())) {
          seen.add(top.toString());
          fields.push(top);
        }
      }
    }
    if (fields.length) {
      const form = out.context.obj({ Fields: fields }) as PDFDict;
      // The default look and fonts the boxes are drawn with, copied across with the pages.
      const da = srcForm?.get(PDFName.of("DA"));
      if (da) form.set(PDFName.of("DA"), da);
      const dr = srcForm?.get(PDFName.of("DR"));
      if (dr) form.set(PDFName.of("DR"), PDFObjectCopier.for(src.context, out.context).copy(dr));
      form.set(PDFName.of("NeedAppearances"), out.context.obj(true));
      out.catalog.set(PDFName.of("AcroForm"), out.context.register(form));
    }
    return { bytes: await out.save(), fields: fields.length };
  } catch {
    return null;
  }
}
