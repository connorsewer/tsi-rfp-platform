import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import type { Db } from "@/lib/domain/db";
import { appendixLines, separateFiles } from "@/lib/exhibits/separate-files";
import { versionBytes } from "@/lib/exhibits/store";
import { exportApprovedDocx } from "./docx";
import { packageFiles } from "./submission";

/**
 * D-238 (SD-PR3). The package as one zip: the Word document of approved answers (the same file
 * Download .docx serves, made again only when something in it changed), each filled questionnaire
 * already exported, and every separate file (D-419) under the name the proposal lists it by,
 * "Appendix A - Work plan.pdf". A picture tied to a question stays inside the Word document.
 */
export async function packageZip(db: Db, rfp_id: string, actor_id: string): Promise<Buffer> {
  const docx = await exportApprovedDocx(db, rfp_id, actor_id, { reuse: true });
  const zip = new JSZip();
  zip.file(path.basename(docx), fs.readFileSync(docx));
  for (const f of packageFiles(db, rfp_id)) if (f.endsWith(".xlsx")) zip.file(path.basename(f), fs.readFileSync(f));
  for (const l of separateFiles(appendixLines(db, rfp_id))) {
    // A file that cannot be read whole is left out, as the authorization leaves it out (submission.ts).
    const bytes = versionBytes(l.file);
    if (bytes) zip.file(l.file_name, bytes);
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
