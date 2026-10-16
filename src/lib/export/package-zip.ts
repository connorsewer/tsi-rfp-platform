import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import type { Db } from "@/lib/domain/db";
import { besideTheDocument, packageExhibits } from "@/lib/exhibits/package";
import { exportApprovedDocx } from "./docx";
import { packageFiles } from "./submission";

/**
 * D-238 (SD-PR3). The package as one zip: the Word document of approved answers (the same file
 * Download .docx serves, made again only when something in it changed), each filled questionnaire
 * already exported, and every exhibit that isn't a picture as "Exhibit 2 - name.pdf". Pictures are
 * inside the Word document.
 */
export async function packageZip(db: Db, rfp_id: string, actor_id: string): Promise<Buffer> {
  const docx = await exportApprovedDocx(db, rfp_id, actor_id, { reuse: true });
  const zip = new JSZip();
  zip.file(path.basename(docx), fs.readFileSync(docx));
  for (const f of packageFiles(db, rfp_id)) if (f.endsWith(".xlsx")) zip.file(path.basename(f), fs.readFileSync(f));
  for (const e of besideTheDocument(packageExhibits(db, rfp_id))) zip.file(e.file_name, e.bytes);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
