import Link from "next/link";
import { and, desc, eq, like, or } from "drizzle-orm";
import { Quiet, Section } from "@/components/decide/section";
import { UploadCopy } from "@/components/export/upload-copy";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { SectionKeys } from "@/components/tsi/section-keys";
import { buttonVariants } from "@/components/ui/button";
import { getDb } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { package_items, requirements, workflow_events } from "@/lib/domain/schema";
import { lastEvent, type ExportEventRow } from "@/lib/export/paths";
import { documentImportsFor } from "@/lib/export/upload";
import { zohoPreview } from "@/lib/export/zoho";
import { uploadEditedCopy } from "./actions";

export const metadata = { title: "Export · TSI RFX" };
export const dynamic = "force-dynamic";

const TH = "border-b border-border py-1.5 pr-3 text-left text-xs font-normal whitespace-nowrap text-muted-foreground";
const TD = "border-b border-border py-1.5 pr-3 align-top";
const LINK = "text-link underline decoration-link/40 underline-offset-2 hover:decoration-link";

/** When a file was last written, and the event that says so (S-03: the file name, never a server path). */
function FileLine({ event, counts }: { event: ExportEventRow; counts: string }) {
  const name = String(event.metadata.path ?? "").split("/").pop();
  return (
    <p className="text-xs text-pretty text-muted-foreground">
      Last written {formatDateTime(event.event_at)}
      {name ? <> as <span className="text-foreground">{name}</span></> : null} · {counts} ·{" "}
      <Link href={`?ev=event:${event.sequence}`} scroll={false} className={LINK}>
        Open event
      </Link>
    </p>
  );
}

const n = (v: unknown) => Number(v ?? 0);
const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/**
 * docs/ui/pages/submit.md (WO-UI-26). Submit › Export: a pre-flight line, the response files
 * (the Word document and each questionnaire, filled as it downloads), the working copy that comes
 * back from Word, and the Zoho CSV. Every export is a new file, reused while its inputs are
 * unchanged; nothing is written to Zoho (rule 8).
 */
export default async function ExportPage({ params }: PageProps<"/rfps/[rfp_id]/export">) {
  const { rfp_id } = await params;
  const db = getDb();

  const questionnaires = db
    .select()
    .from(package_items)
    .where(and(eq(package_items.rfp_id, rfp_id), or(eq(package_items.document_type, "questionnaire"), like(package_items.original_filename, "%.xlsx"))))
    .all()
    .filter((q) => q.version_status !== "superseded");

  // S-02: the pre-flight. Questions without an approved answer, and questionnaire cells that would go out empty.
  const latest = latestResponses(db, rfp_id);
  const reqs = db.select({ id: requirements.requirement_id, kind: requirements.kind, slot: requirements.answer_slot }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all();
  const questions = reqs.filter((r) => r.kind === "question");
  const approved = (id: string) => latest.get(id)?.status === "approved";
  const open = questions.filter((q) => !approved(q.id));
  const undrafted = open.filter((q) => !latest.get(q.id) || latest.get(q.id)!.status === "not_started").length;
  const emptySlots = questionnaires.length > 0 ? reqs.filter((r) => r.slot && !approved(r.id)).length : 0;
  const openHref = `/rfps/${rfp_id}/drafting${open.length > undrafted ? "?filter=review" : undrafted > 0 ? "?filter=todraft" : ""}`;

  const docx = lastEvent(db, rfp_id, "export.docx_created");
  const filled = new Map(questionnaires.map((q) => [q.package_item_id, lastFill(db, rfp_id, q.package_item_id)] as const));
  const csv = lastEvent(db, rfp_id, "export.zoho_csv_created");
  const preview = zohoPreview(db, rfp_id);
  const uploads = documentImportsFor(db, rfp_id);

  return (
    <div className="@container flex max-w-[68ch] flex-col gap-3">
      <SectionKeys
        acts={[
          { key: "x", label: "Download the Word document", target: "#export-docx" },
          { key: "w", label: "Download a working copy to edit in Word", target: "#export-working" },
        ]}
      />
      <p className="text-[13px] text-pretty">
        {questions.length === 0 ? (
          <span className="font-medium">No questions have been extracted yet.</span>
        ) : (
          <>
            <span className="font-medium">
              {(questions.length - open.length).toLocaleString()} of {plural(questions.length, "question")} approved
            </span>
            {emptySlots > 0 && <>, {plural(emptySlots, "questionnaire cell")} would go out empty</>}.{" "}
            {open.length > 0 && (
              <Link href={openHref} className={LINK}>
                Open the {open.length.toLocaleString()} still to approve
              </Link>
            )}
          </>
        )}
      </p>
      <p className="text-[13px] text-pretty text-muted-foreground">Every export is a new file and is kept on the RFP&rsquo;s Activity. The buyer&rsquo;s originals are never edited, and nothing is sent anywhere.</p>

      <div className="rounded-md border border-border bg-surface px-3">
        <Section n={1} id="s-docx" title="Response files" ev={docx ? `event:${docx.sequence}` : undefined}>
          <Quiet>
            Approved answers only. The Word document follows requirement order with sources and checks, and lists everything still open at the end under &ldquo;Not yet approved&rdquo;.
            {questionnaires.length > 0 && " Each questionnaire comes back with every approved answer in the cell its requirement names; the buyer's formatting is kept."}
          </Quiet>
          <div className="flex flex-wrap items-center gap-2">
            <a id="export-docx" href={`/rfps/${rfp_id}/export/word?copy=approved`} download className={buttonVariants({ variant: "default" })}>
              Download the Word document
            </a>
            {questionnaires.map((q) => (
              <a key={q.package_item_id} href={`/rfps/${rfp_id}/export/questionnaire/${q.package_item_id}`} download className={buttonVariants({ variant: "outline" })}>
                Download {q.original_filename ?? q.normalized_display_name}
              </a>
            ))}
          </div>
          {docx && <FileLine event={docx} counts={`${n(docx.metadata.approved_count)} approved, ${n(docx.metadata.not_yet_approved_count)} not yet approved`} />}
          {[...filled.values()].map(
            (f) =>
              f && (
                <FileLine
                  key={f.sequence}
                  event={f}
                  counts={[
                    plural(n(f.metadata.cells_written), "cell") + " filled",
                    Array.isArray(f.metadata.unslotted) && f.metadata.unslotted.length > 0 ? `${f.metadata.unslotted.length} approved ${f.metadata.unslotted.length === 1 ? "answer has" : "answers have"} no cell and ${f.metadata.unslotted.length === 1 ? "is" : "are"} in the Word document` : null,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                />
              ),
          )}
          {questionnaires.length === 0 && (
            <Quiet>
              No questionnaire in the package. If the buyer sent a response workbook, add it on{" "}
              <Link href={`/rfps/${rfp_id}/package`} className={LINK}>
                Package › Files
              </Link>
              .
            </Quiet>
          )}
        </Section>

        <Section n={2} id="s-word" title="Edit in Word">
          <Quiet>
            A working copy has every answer, drafts included, with a box for each one still unwritten. Edit it in Word, with Track Changes on if you like, and upload it here: each changed answer comes back to accept or reject, and an accepted change is saved as its next version.
          </Quiet>
          <div className="flex flex-wrap items-center gap-2">
            <a id="export-working" href={`/rfps/${rfp_id}/export/word`} download className={buttonVariants({ variant: "outline" })}>
              Download working copy
            </a>
            <UploadCopy upload={uploadEditedCopy.bind(null, rfp_id)} />
          </div>
          {uploads.length > 0 && (
            <ul className="flex flex-col gap-1 text-[13px]">
              {uploads.slice(0, 5).map((u) => (
                <li key={u.document_import_id} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="min-w-0 truncate">{u.file_name}</span>
                  <span className="text-xs text-muted-foreground">{formatDateTime(u.uploaded_at)}</span>
                  {u.summary.changed === 0 ? (
                    <span className="text-xs text-muted-foreground">no changes</span>
                  ) : (
                    <Link href={`/rfps/${rfp_id}/export/changes/${u.document_import_id}`} className={`text-xs ${LINK}`}>
                      {u.pending ? `${u.pending} to review` : `${u.accepted} of ${u.summary.changed} accepted`}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section n={3} id="s-zoho" title="Zoho" ev={csv ? `event:${csv.sequence}` : undefined}>
          <Quiet>What this RFP would send to Zoho&rsquo;s RFP record. {preview.note} Zoho isn&rsquo;t connected, so its current values aren&rsquo;t shown.</Quiet>
          <div className="flex flex-wrap items-center gap-2">
            <a href={`/rfps/${rfp_id}/export/zoho`} download className={buttonVariants({ variant: "outline" })}>
              Download the CSV
            </a>
          </div>
          {csv && <FileLine event={csv} counts={plural(n(csv.metadata.row_count), "row")} />}
          <details className="group/zoho">
            <summary className={`cursor-pointer text-[13px] select-none ${LINK}`}>Show the {preview.rows.length} fields</summary>
            <div className="mt-2 overflow-x-auto" role="region" aria-label="Zoho field preview" tabIndex={0}>
              <table className="w-full min-w-[34rem] border-separate border-spacing-0 text-[13px]">
                <thead>
                  <tr>
                    <th scope="col" className={TH}>
                      Field
                    </th>
                    <th scope="col" className={TH}>
                      Value here
                    </th>
                    <th scope="col" className={TH}>
                      Zoho field
                    </th>
                    <th scope="col" className={TH}>
                      On conflict
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row) => (
                    <tr key={row.field}>
                      <th scope="row" className={`${TD} text-left font-medium`}>
                        {row.field}
                      </th>
                      <td className={`${TD} text-pretty`}>{/^\d{4}-\d\d-\d\dT/.test(row.app_value) ? formatDateTime(row.app_value) : label(row.app_value)}</td>
                      <td className={`${TD} text-muted-foreground`}>
                        {row.zoho_module === "unmapped" ? "Unmapped" : row.zoho_field === "unmapped" ? `${row.zoho_module}, field not confirmed` : `${row.zoho_module} · ${row.zoho_field}`}
                      </td>
                      <td className={`${TD} text-muted-foreground`}>{row.conflict_policy.replace(/_/g, " ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </Section>
      </div>
    </div>
  );
}

/** The last fill of one questionnaire. */
function lastFill(db: ReturnType<typeof getDb>, rfp_id: string, package_item_id: string): ExportEventRow | undefined {
  return db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "export.xlsx_filled"), eq(workflow_events.related_object_id, package_item_id)))
    .orderBy(desc(workflow_events.sequence))
    .get();
}
