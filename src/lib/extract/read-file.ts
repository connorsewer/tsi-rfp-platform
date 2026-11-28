import { eq } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { package_items } from "@/lib/domain/schema";
import { count } from "@/lib/format/count";
import { readAddendumRequirements, addendumAdditions } from "@/lib/ingest/addendum-requirements";
import { openAddendumAnswers, readAddendumAnswers } from "@/lib/rfp/addendum-answers";
import { rereadRefusal, rereadRequirements } from "./reread";
import { fileReadOf, type FileRead } from "./sources";

/**
 * Read this file: the read one file's type calls for, on its own row on Files, instead of Read the
 * RFP again for everything. A file typed Addendum gets the addendum read (the buyer's answers it
 * gives, and the questions it adds when nobody chose Read or Not read for it), never a requirements
 * read; any other file read for requirements gets the requirements read, replacing only the untouched
 * rows that came only from it (reread.ts keeps what people worked on). Which files are Read stays
 * sources.ts's call. Every other file, row and field is left as it is.
 */

/** Why this file can't be read on its own now, or what the read will be. Pure of the model; no spend. */
export function readFilePlan(db: Db, rfp_id: string, package_item_id: string, opts: { anyway?: boolean } = {}): FileRead {
  const refusal = rereadRefusal(db, rfp_id, package_item_id, opts);
  if (refusal) return { refusal };
  return fileReadOf(db, rfp_id, package_item_id);
}

const nameOf = (db: Db, package_item_id: string) => {
  const f = db.select({ a: package_items.original_filename, b: package_items.normalized_display_name }).from(package_items).where(eq(package_items.package_item_id, package_item_id)).get();
  return f?.a ?? f?.b ?? "The file";
};

/** Runs the read and returns the sentence the job line says. Throws when it can't read, as the whole-RFP read does. */
export async function readOneFile(db: Db, gateway: AiGateway, rfp_id: string, package_item_id: string, correlation_id: string, actor_id: string, opts: { anyway?: boolean } = {}): Promise<string> {
  const plan = readFilePlan(db, rfp_id, package_item_id, opts);
  if (plan.refusal) throw new Error(plan.refusal);
  const name = nameOf(db, package_item_id);

  if (plan.kind === "addendum") {
    await readAddendumRequirements(db, gateway, rfp_id, [package_item_id], correlation_id, { again: true });
    await readAddendumAnswers(db, gateway, rfp_id, [package_item_id], correlation_id, { again: true });
    const answers = openAddendumAnswers(db, rfp_id).filter((a) => a.package_item_id === package_item_id).length;
    const added = addendumAdditions(db, rfp_id, package_item_id).length;
    if (!answers && !added) return `Read ${name} as an addendum: no buyer answers or new questions found that are not already handled.`;
    return `Read ${name} as an addendum: ${[answers && `${count(answers, "answer")} from the buyer waiting on Q&A`, added && `${count(added, "new question")} offered`].filter(Boolean).join(", ")}.`;
  }

  const r = await rereadRequirements(db, gateway, rfp_id, correlation_id, actor_id, { file: package_item_id, anyway: opts.anyway });
  const kept = r.kept ? ` ${count(r.kept, "requirement")} from other files or that people worked on stayed as they were.` : "";
  return `Read ${name} again: ${count(r.written, "requirement")} found${r.replaced ? `, ${count(r.replaced, "untouched row")} from it replaced` : ""}.${kept}`;
}
