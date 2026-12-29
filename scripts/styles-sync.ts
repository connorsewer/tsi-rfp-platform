/**
 * D-653. Writes the style catalog from the TSI Style Template and copies its styles into the five
 * proposal templates. Run after the Style Template changes:
 *   npm run styles:sync
 * src/lib/export/styles/style-template.test.ts fails while the catalog or a template is out of date.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import JSZip from "jszip";
import { TEMPLATE_IDS, templatePath } from "../src/lib/export/proposal/templates";
import { catalogSource } from "../src/lib/export/styles/catalog-source";
import { withTemplateStyles } from "../src/lib/export/styles/style-template";

const root = process.cwd();
const source = readFileSync(join(root, "assets/style-template/styles.xml"), "utf8");

const catalogPath = join(root, "src/lib/export/styles/catalog.generated.ts");
const before = readFileSync(catalogPath, "utf8");
const after = catalogSource(source);
writeFileSync(catalogPath, after);
console.log(after === before ? "catalog was current" : "catalog updated");

(async () => {
  for (const id of TEMPLATE_IDS) {
    const file = templatePath(id);
    const zip = await JSZip.loadAsync(readFileSync(file));
    const styles = await zip.file("word/styles.xml")!.async("string");
    const synced = withTemplateStyles(styles, source);
    if (synced === styles) {
      console.log(`${id}: current`);
      continue;
    }
    zip.file("word/styles.xml", synced, { createFolders: false });
    writeFileSync(file, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
    console.log(`${id}: styles updated`);
  }
})();
