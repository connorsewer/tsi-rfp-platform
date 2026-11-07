import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, desc, eq } from "drizzle-orm";
import JSZip from "jszip";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { appendixLines, separateFiles } from "@/lib/exhibits/separate-files";
import { versionBytes } from "@/lib/exhibits/store";
import { exportDir, recordEvent, stamp } from "./paths";
import { buildProposal, proposalOpen } from "./proposal/build";
import { packageFiles } from "./submission";

/**
 * A Word file's own words, apart from the time its parts were zipped: two builds of the same
 * proposal differ only there, so this says whether the proposal itself changed.
 */
async function wordDigest(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const h = crypto.createHash("sha256");
  for (const name of Object.keys(zip.files).sort()) {
    const f = zip.files[name];
    if (f.dir) continue;
    h.update(`${name}\n`);
    h.update(await f.async("nodebuffer"));
  }
  return h.digest("hex");
}

/**
 * D-419 (Connor, 11-06): the Word file in the package is the branded proposal, never the plain Word
 * document, which carries internal notes. It is kept under `data/exports/<rfp_id>/` with a
 * `proposal.downloaded` event holding its path, so the authorization covers the file that went in
 * the .zip. The same proposal again reuses that file. Before the proposal opens there is none.
 */
export async function packageProposal(db: Db, rfp_id: string, actor_id: string): Promise<{ file: string; name: string } | null> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp || !proposalOpen(rfp.lifecycle_state)) return null;
  const built = await buildProposal(db, rfp_id);
  const digest = await wordDigest(built.buffer);
  const last = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "proposal.downloaded")))
    .orderBy(desc(workflow_events.sequence))
    .all()
    .find((e) => typeof e.metadata.path === "string");
  if (last && last.metadata.digest === digest && last.metadata.file_name === built.file_name) {
    const file = path.resolve(process.cwd(), String(last.metadata.path));
    if (fs.existsSync(file)) return { file, name: built.file_name };
  }
  const file = path.join(exportDir(rfp_id), `${stamp()}-${digest.slice(0, 8)}-proposal.docx`);
  fs.writeFileSync(file, built.buffer);
  recordEvent(db, {
    rfp_id,
    event_type: "proposal.downloaded",
    actor_id,
    actor_type: "user",
    correlation_id: `proposal-${rfp_id}`,
    related_object_type: "proposal",
    metadata: { file_name: built.file_name, questions: built.questions, answered: built.answered, appendices: built.appendices, unfilled: built.unfilled, path: path.relative(process.cwd(), file), digest, in_zip: true },
  });
  return { file, name: built.file_name };
}

/**
 * D-238 (SD-PR3), D-419. The package as one zip: the branded proposal once it opens, each filled
 * questionnaire already exported, and every separate file under the name the proposal lists it by,
 * "Appendix A - Work plan.pdf". The plain Word document never goes in.
 */
export async function packageZip(db: Db, rfp_id: string, actor_id: string): Promise<Buffer> {
  const zip = new JSZip();
  const proposal = await packageProposal(db, rfp_id, actor_id);
  if (proposal) zip.file(proposal.name, fs.readFileSync(proposal.file));
  for (const f of packageFiles(db, rfp_id)) if (f.endsWith(".xlsx")) zip.file(path.basename(f), fs.readFileSync(f));
  for (const l of separateFiles(appendixLines(db, rfp_id))) {
    // A file that cannot be read whole is left out, as the authorization leaves it out (submission.ts).
    const bytes = versionBytes(l.file);
    if (bytes) zip.file(l.file_name, bytes);
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
