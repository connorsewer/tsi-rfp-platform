import { questionAbove, questionWords } from "@/lib/write/checkbox-options";
import fs from "node:fs";
import path from "node:path";
import { and, asc, eq, inArray } from "drizzle-orm";
import { HeadingLevel, Paragraph } from "docx";
import type { Db } from "@/lib/domain/db";
import { bandFor, weakestCheck } from "@/lib/draft/confidence";
import { isApprovedStatus } from "@/lib/review/approved";
import { answersOut } from "./answers-out";
import { content_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { exportDir, exportKey, recordEvent, reusableExport, stamp } from "./paths";
import { DARK, type BodyPart, GREY, brandedDocx, figureParagraph, heading, para, sectionHeading, taggedBody, text } from "./word";
import { headingsToWrite, printedHeading, inDocumentOrder, levelOf, printedOutline, questionLevel } from "@/lib/extract/outline";
import { headingPrints, printOf } from "@/lib/extract/heading-print";
import { labelFixer, printedLabels } from "@/lib/rfp/source-label";
import { printable } from "@/lib/text/printable";
import { destinations, FORM_LINE, leavesWord, pointsToForm } from "@/lib/extract/destinations";
import { leadIns, leadInToWrite } from "@/lib/write/lead-in";
import { untouchedAi } from "@/lib/draft/authorship";
import { policy } from "@/config/policy";
import { figureFiles } from "@/lib/exhibits/figure-files";
import { figureIds } from "@/lib/exhibits/figures";
import { packageExhibits } from "@/lib/exhibits/package";
import { appendixLines, seeLabels, separateFiles } from "@/lib/exhibits/separate-files";
import { teamDay } from "@/lib/time/days";
import { rowNamer } from "@/lib/extract/row-name";

/**
 * WO-export item 1. A TSI-branded Word document of each question's latest answer (D-565: approved or
 * not), in requirement order, with the sources, the governance checks and whether it is approved kept next
 * to each one. Nothing here is a package item: an export is a new file. Each answer
 * sits in a tagged content control without its citation markers, so an edited
 * copy can come back through Submit › Export (word-tags.ts).
 *
 * `reuse`: when the answers and their approvals are the same as at the last export and that file is still
 * on disk, return it and record nothing (S-04). The download route passes it; scripts don't.
 */
export async function exportBuyerDocx(db: Db, rfp_id: string, actor_id = "export.exportBuyerDocx", opts: { reuse?: boolean } = {}): Promise<string> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) throw new Error(`exportBuyerDocx: no RFP ${rfp_id}`);

  const out = answersOut(db, rfp_id);
  // D-174: in the RFP's own order, so each answer can sit under the RFP's heading for it.
  const ordered = inDocumentOrder(db, rfp_id);
  // D-261: a heading that doesn't print is left out; with no table of contents here, inside-only ones print as headings.
  const prints = headingPrints(db, rfp_id, { rows: ordered });
  const { paths, levels } = printedOutline(ordered, printOf(prints));
  // D-250: a question a person sent somewhere other than Word goes out there, so it isn't here, answered or not.
  const places = destinations(db, rfp_id);
  const elsewhere = (id: string) => leavesWord(places.get(id));
  // D-426: one sent to the buyer's form keeps its place under its heading, with a pointer and no answer.
  const toForm = (id: string) => pointsToForm(places.get(id));
  const rows = ordered
    .filter((requirement) => out.has(requirement.requirement_id) && !elsewhere(requirement.requirement_id))
    .map((requirement) => ({ requirement, answer: out.get(requirement.requirement_id)! }));
  const forms = ordered.filter((r) => r.kind === "question" && toForm(r.requirement_id));

  const answeredIds = new Set(rows.map((r) => r.requirement.requirement_id));
  const open = db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .orderBy(asc(requirements.ordinal))
    .all()
    .filter((r) => !answeredIds.has(r.requirement_id) && !elsewhere(r.requirement_id));

  // One lookup for every cited source, rather than one per answer.
  const citedIds = [...new Set(rows.flatMap((r) => r.answer.source_content_item_ids))];
  const sources = new Map(
    (citedIds.length ? db.select().from(content_items).where(inArray(content_items.content_item_id, citedIds)).all() : [])
      .map((c) => [c.content_item_id, c] as const),
  );

  // Answers whose words are still the drafter's. The cover counts exactly these.
  const untouched = untouchedAi(db, rfp_id);
  const aiLine = policy.export.ai_unedited_line.value;
  const aiUnedited = rows.filter((r) => untouched.has(r.answer.response_item_id)).length;
  const approvedCount = rows.filter((r) => isApprovedStatus(r.answer.status)).length;

  // D-233: the pictures the answers show; a new version of one is a new file.
  const figures = figureFiles(db, rfp_id, [...new Set(rows.flatMap((r) => figureIds(r.answer.response_text)))]);
  // D-238: the exhibits that go out with it. Each tied answer says which; a picture goes in under Exhibits.
  const exhibits = packageExhibits(db, rfp_id);
  // D-419: a file that goes separately is called by the name the proposal and the .zip use; a picture keeps its number.
  const lines = appendixLines(db, rfp_id);
  const lineOf = new Map(separateFiles(lines).flatMap((l) => (l.file.exhibit_id ? [[l.file.exhibit_id, l] as const] : [])));
  const nameOf = (e: (typeof exhibits)[number]) => lineOf.get(e.exhibit_id)?.label ?? `Exhibit ${e.number}`;
  const seeOf = new Map<string, string[]>();
  for (const e of exhibits) for (const r of e.requirement_ids) seeOf.set(r, [...(seeOf.get(r) ?? []), nameOf(e)]);
  const exhibitPictures = figureFiles(db, rfp_id, exhibits.filter((e) => e.kind === "image").map((e) => e.exhibit_id));
  // D-610: the file is reused only when every row it reads is the same. Each row goes into the key whole, so a
  // question's words, number, level or place can never print as they were; a change that prints nothing only
  // costs a new file. "rows:1": a file keyed before D-610 is not reused.
  const rowKey = db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.requirement_id)).all().map((r) => JSON.stringify(r));
  // A heading's print can come from another RFP (D-261 carried), so it is keyed as it reads, not from the row.
  const printKey = [...prints].map(([id, p]) => `${id}:${p.value}`);
  const placeKey = [...places].map(([id, d]) => `${id}:${d.value}:${d.from}:${d.noCell ? "no-cell" : ""}`).sort();
  const key = exportKey(["rows:1", rfp.rfp_name, rfp.issuer_name ?? "", ...rowKey, "prints", ...printKey, "places", ...placeKey, "answers", ...rows.map((r) => `${r.requirement.requirement_id}:${r.answer.version}:${approvalWords(r.answer.status)}`), "sources", ...[...sources.values()].map((c) => `${c.content_item_id}:${c.title}:${c.trust_status}`), "ai", aiLine, ...rows.filter((r) => untouched.has(r.answer.response_item_id)).map((r) => r.answer.response_item_id), "figures", ...[...figures.values()].map((f) => `${f.exhibit_id}:${f.sha256}`), "exhibits", ...exhibits.map((e) => `${e.number}:${e.exhibit_id}:${e.sha256}:${e.name}:${e.requirement_ids.join(",")}`), "separate", ...separateFiles(lines).map((l) => `${l.file.exhibit_id ?? ""}:${l.title}:${l.file_name}`)]);
  if (opts.reuse) {
    const last = reusableExport(db, rfp_id, "export.docx_created", key);
    if (last) return last.file;
  }

  const children: BodyPart[] = [];
  const fix = labelFixer(db, rfp_id);
  const named = rowNamer(db, rfp_id);
  const printed = printedLabels(db, rfp_id);
  // A heading is written once, above the first answer under it; one with no answer under it waits.
  const written = new Set<string>();
  // D-221: a row marked Lead-in goes in word for word, once, above the first answer it introduces.
  const leads = leadIns(ordered, fix);
  const leadsWritten = new Set<string>();
  // D-426: the answers and the questions sent to the buyer's form, in the RFP's order.
  const answerOf = new Map(rows.map((r) => [r.requirement.requirement_id, r.answer] as const));
  const formIds = new Set(forms.map((r) => r.requirement_id));
  for (const requirement of ordered.filter((r) => answerOf.has(r.requirement_id) || formIds.has(r.requirement_id))) {
    const label = named(requirement);
    const path = paths.get(requirement.requirement_id) ?? [];
    for (const h of headingsToWrite(path, written)) children.push(sectionHeading(printedHeading(h, printed), levels.get(h.requirement_id) ?? levelOf(h)));
    const lead = leadInToWrite(leads, requirement.requirement_id, leadsWritten);
    if (lead) children.push(para([lead.label, printable(lead.text)].filter(Boolean).join(" ")));
    const answer = answerOf.get(requirement.requirement_id);
    children.push(heading([fix(requirement.source_label), questionAbove(requirement, answer?.response_text ?? "")].filter(Boolean).join(" · "), questionLevel(path, levels)));
    if (!answer) {
      children.push(para(FORM_LINE, { after: 120 }));
      continue;
    }
    children.push(...taggedBody({ target_type: "response_item", target_id: requirement.requirement_id, version: answer.version, mode: "s" }, `Answer ${label}`, answer.response_text, [], figures).paragraphs);

    // D-238: the export alone says it; the answer's own words don't change.
    const see = seeLabels(seeOf.get(requirement.requirement_id) ?? []);
    if (see) children.push(para(see, { after: 80 }));

    const cited = answer.source_content_item_ids
      .map((id) => sources.get(id))
      .filter((c) => c !== undefined)
      .map((c) => `${c.title} (${c.trust_status.replace(/_/g, " ")})`);
    children.push(para(`Sources: ${cited.length ? cited.join("; ") : "none recorded"}`, { size: 17, color: GREY, italics: true, after: 40 }));

    const counts = { green: 0, amber: 0, red: 0, blocked: 0 };
    for (const f of answer.governance_flags) if (f.verdict in counts) counts[f.verdict as keyof typeof counts] += 1;
    // The weakest checked dimension, not the drafter's grade of its own draft.
    const weakest = answer.confidence_profile ? weakestCheck(answer.confidence_profile, { claims: answer.claims.length }) : undefined;
    // A blocked claim is the one a reader most needs to see, so it is never left out.
    const blocked = counts.blocked ? `, ${counts.blocked} blocked` : "";
    children.push(
      para(
        `${approvalWords(answer.status)}. Weakest check: ${weakest === undefined ? "not checked" : bandFor(weakest)}; checks: ${counts.green} green, ${counts.amber} amber, ${counts.red} red${blocked}.`,
        { size: 17, color: GREY, italics: true, after: 60 },
      ),
    );
    if (untouched.has(answer.response_item_id)) children.push(para(aiLine, { size: 17, color: GREY, italics: true, after: 60 }));
  }

  // D-238: the exhibits, in number order. A picture is shown here; any other file goes in the package beside this document.
  if (exhibits.length) {
    children.push(
      new Paragraph({ heading: HeadingLevel.HEADING_1, spacing: { before: 480, after: 120 }, children: [text("Exhibits", { size: 30, bold: true, color: DARK })] }),
    );
    for (const e of exhibits) {
      const line = lineOf.get(e.exhibit_id);
      children.push(heading(line ? line.title : `Exhibit ${e.number}: ${e.name}`, 2));
      const picture = exhibitPictures.get(e.exhibit_id);
      if (picture && !line) children.push(figureParagraph(picture));
      else children.push(para(`Sent as a separate file: “${line?.file_name ?? e.file_name}”.`, { size: 19, color: GREY, after: 60 }));
      children.push(para(`Tied to ${e.for.join(", ")}.`, { size: 17, color: GREY, italics: true, after: 120 }));
    }
  }

  children.push(
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      spacing: { before: 480, after: 120 },
      children: [text("No answer yet", { size: 30, bold: true, color: DARK })],
    }),
    para(
      open.length === 0
        ? "Every question has an answer."
        : `${open.length} ${open.length === 1 ? "question has" : "questions have"} no answer yet. They are listed so a reader can see what this draft does not yet cover.`,
      { size: 19, color: GREY, after: 180 },
    ),
    ...open.map((r) => para(`${[fix(r.source_label), questionWords(r)].filter(Boolean).join(" · ")}`, { size: 19, after: 60 })),
  );

  const buffer = await brandedDocx(
    {
      title: rfp.rfp_name,
      subtitle: rfp.issuer_name,
      lines: [
        `Generated ${teamDay()}`,
        ...(rows.length ? [approvedCount === rows.length ? "Every answer is approved." : `${approvedCount} of ${rows.length} answers are approved. Each answer says whether it is.`] : []),
        ...(aiUnedited > 0 ? [`${aiUnedited} of ${rows.length} answers are AI-drafted and unchanged.`] : []),
      ],
    },
    children,
  );

  const file = path.join(exportDir(rfp_id), `${stamp()}-responses.docx`);
  fs.writeFileSync(file, buffer);

  recordEvent(db, {
    rfp_id,
    event_type: "export.docx_created",
    actor_id,
    correlation_id: `export-${rfp_id}`,
    related_object_type: "export_file",
    // The answer versions this file carries, so "Start from last time" reuses what went out.
    metadata: { path: path.relative(process.cwd(), file), answer_count: rows.length, approved_count: approvedCount, unanswered_count: open.length, ai_unedited_count: aiUnedited, exhibit_count: exhibits.length, key, response_item_ids: rows.map((r) => r.answer.response_item_id) },
  });
  return file;
}

/** D-565: approval is said beside each answer, as a record; it never decides whether the answer is in the file. */
const approvalWords = (status: string): string => (isApprovedStatus(status) ? "Approved" : "Not approved yet");

/**
 * What a Word document's event says it holds. A file made before D-565 held approved answers only: its
 * `approved_count` was every answer, and it did not count questions with no answer (its `not_yet_approved_count`
 * also held drafted ones), so that count is null.
 */
export function wordCounts(metadata: Record<string, unknown>): { answers: number; approved: number; unanswered: number | null } {
  const n = (v: unknown) => Number(v ?? 0);
  if (metadata.answer_count === undefined) return { answers: n(metadata.approved_count), approved: n(metadata.approved_count), unanswered: null };
  return { answers: n(metadata.answer_count), approved: n(metadata.approved_count), unanswered: n(metadata.unanswered_count) };
}
