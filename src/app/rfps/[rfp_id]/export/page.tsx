import { countLocale } from "@/lib/format/count";
import { and, desc, eq, like, or } from "drizzle-orm";
import Link from "next/link";
import { Quiet, Section } from "@/components/decide/section";
import { UploadCopy } from "@/components/export/upload-copy";
import { formatDateTime, formatDeadlineTime } from "@/components/rfp/dates";
import { rfpFrameForPage } from "@/lib/rfp/frame";
import { label } from "@/components/rfp/labels";
import { RailBlock, StageColumns } from "@/components/rfp/stage-columns";
import { Meter } from "@/components/tsi/meter";
import { PageFrame, SectionHeading } from "@/components/tsi/page-header";
import { SectionKeys } from "@/components/tsi/section-keys";
import { TextLink } from "@/components/tsi/text-link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHead } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { getDb } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { package_items, requirements, workflow_events } from "@/lib/domain/schema";
import { lastEvent, type ExportEventRow } from "@/lib/export/paths";
import { documentImportsFor } from "@/lib/export/upload";
import { crmPreview } from "@/lib/export/crm";
import { uploadEditedCopy } from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Export · TSI RFX" };
export const dynamic = "force-dynamic";


/** When a file was last written, and the event that says so (S-03: the file name, never a server path). */
function FileLine({ event, counts, inline }: { event: ExportEventRow; counts: string; inline?: boolean }) {
  const name = String(event.metadata.path ?? "").split("/").pop();
  const Tag = inline ? "span" : "p";
  return (
    <Tag className="text-meta text-pretty text-muted-foreground">
      Last written {formatDateTime(event.event_at)}
      {name ? <> as <span className="text-foreground">{name}</span></> : null} · {counts} ·{" "}
      <TextLink href={`?ev=event:${event.sequence}`} scroll={false}>
        Open event
      </TextLink>
    </Tag>
  );
}

/** One file: its name and what it holds on the left, its buttons on the right. */
function FileRow({ name, what, line, children }: { name: React.ReactNode; what: React.ReactNode; line?: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-t border-border py-3 first:border-t-0 first:pt-0">
      <span className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">
        <span className="text-table font-semibold break-words">{name}</span>
        <span className="text-meta text-pretty text-muted-foreground">{what}</span>
        {line}
      </span>
      <span className="flex shrink-0 flex-wrap items-center gap-2">{children}</span>
    </li>
  );
}

const n = (v: unknown) => Number(v ?? 0);

/**
 * docs/ui/pages/submit.md (WO-UI-26). Submit › Export: a pre-flight line, the response files
 * (the Word document and each questionnaire, filled as it downloads), the working copy that comes
 * back from Word, and the CRM CSV. Every export is a new file, reused while its inputs are
 * unchanged; nothing is written to the CRM (rule 8).
 */
export default async function ExportPage({ params }: PageProps<"/rfps/[rfp_id]/export">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  // Dates in the CRM preview read on the RFP header's clock, zone named (audit 2 RF-03).
  const frame = rfpFrameForPage(db, rfp_id);
  const when = (iso: string) => (frame ? formatDeadlineTime(iso, frame.rfp.submission_timezone, frame.deadlineSource) : formatDateTime(iso));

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
  const openHref = open.length > undrafted ? `/rfps/${rfp_id}/review/approve` : `/rfps/${rfp_id}/drafting${undrafted > 0 ? "?filter=todraft" : ""}`;

  const docx = lastEvent(db, rfp_id, "export.docx_created");
  const filled = new Map(questionnaires.map((q) => [q.package_item_id, lastFill(db, rfp_id, q.package_item_id)] as const));
  const csv = lastEvent(db, rfp_id, "export.zoho_csv_created");
  const preview = crmPreview(db, rfp_id);
  const uploads = documentImportsFor(db, rfp_id);

  const approvedCount = questions.length - open.length;

  const rail = (
    <>
      <RailBlock id="preflight-h" label="Before you export">
        {questions.length === 0 ? (
          <p className="text-title-sm font-semibold text-muted-foreground">No questions extracted yet</p>
        ) : (
          <>
            <p className="text-title-sm font-semibold tabular-nums">
              {approvedCount.toLocaleString()} of {countLocale(questions.length, "question")} approved
            </p>
            <Meter value={approvedCount} max={questions.length} label="Questions approved" barClassName="w-full max-w-48" />
            {emptySlots > 0 && <p className="text-table text-muted-foreground">{countLocale(emptySlots, "questionnaire cell")} would go out empty.</p>}
          </>
        )}
      </RailBlock>
      {/* Audit RF-17 (P3): while answers are open, the next act is approving them; once all are in, it is the buyer's file. */}
      <div className="flex flex-col items-start gap-2 border-t border-border pt-5">
        {open.length > 0 ? (
          <Link href={openHref} className={buttonVariants({ variant: "default" })}>
            Open the {open.length.toLocaleString()} still to approve
          </Link>
        ) : (
          <a href={`/rfps/${rfp_id}/export/word?copy=approved`} download className={buttonVariants({ variant: "default" })}>
            Download the Word document
          </a>
        )}
        <p className="text-meta text-pretty text-muted-foreground">Every export is a new file, kept on the RFP&rsquo;s Activity. The buyer&rsquo;s originals are never edited, and the app never sends these files; a person does.</p>
      </div>
    </>
  );

  return (
    <PageFrame width="wide">
      <SectionKeys
        acts={[
          { key: "x", label: "Download the Word document", target: "#export-docx" },
          { key: "w", label: "Download a working copy to edit in Word", target: "#export-working" },
        ]}
      />
      <StageColumns rail={rail} railLabel="Pre-flight and the export">
        <div className="border-t border-border">
          <Section n={1} id="s-docx" title="For the buyer" ev={docx ? `event:${docx.sequence}` : undefined}>
            <ul className="flex flex-col">
              <FileRow
                name="Word document"
                what="Approved answers in requirement order, with sources and checks. Anything still open is listed at the end under &ldquo;Not yet approved&rdquo;."
                line={docx && <FileLine event={docx} counts={`${n(docx.metadata.approved_count)} approved, ${n(docx.metadata.not_yet_approved_count)} not yet approved`} />}
              >
                <a id="export-docx" href={`/rfps/${rfp_id}/export/word?copy=approved`} download className={buttonVariants({ variant: "outline", size: "sm" })}>
                  Download .docx
                </a>
              </FileRow>
              {questionnaires.map((q) => {
                const f = filled.get(q.package_item_id);
                return (
                  <FileRow
                    key={q.package_item_id}
                    name={q.original_filename ?? q.normalized_display_name}
                    what="Every approved answer in the cell its requirement names; the buyer&rsquo;s formatting is kept."
                    line={
                      f && (
                        <FileLine
                          event={f}
                          counts={[
                            countLocale(n(f.metadata.cells_written), "cell") + " filled",
                            Array.isArray(f.metadata.unslotted) && f.metadata.unslotted.length > 0 ? `${f.metadata.unslotted.length} approved ${f.metadata.unslotted.length === 1 ? "answer has" : "answers have"} no cell and ${f.metadata.unslotted.length === 1 ? "is" : "are"} in the Word document` : null,
                          ]
                            .filter(Boolean)
                            .join(", ")}
                        />
                      )
                    }
                  >
                    <a href={`/rfps/${rfp_id}/export/questionnaire/${q.package_item_id}`} download className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Download .xlsx
                    </a>
                  </FileRow>
                );
              })}
            </ul>
            {questionnaires.length === 0 && (
              <Quiet>
                No questionnaire in the package. If the buyer sent a response workbook, add it on <TextLink href={`/rfps/${rfp_id}/package`}>Triage › Files and checks</TextLink>.
              </Quiet>
            )}
          </Section>

          <Section n={2} id="s-word" title="For editing">
            <ul className="flex flex-col">
              <FileRow name="Working copy" what="Every answer, drafts included, with a box for each one still unwritten. Edit it in Word, Track Changes on if you like, and upload it: each changed answer comes back to accept or reject.">
                <a id="export-working" href={`/rfps/${rfp_id}/export/word`} download className={buttonVariants({ variant: "outline", size: "sm" })}>
                  Download .docx
                </a>
                <UploadCopy size="sm" label="Upload edited copy" upload={uploadEditedCopy.bind(null, rfp_id)} />
              </FileRow>
            </ul>
            {uploads.length > 0 && (
              <ul className="flex flex-col text-table">
                {uploads.slice(0, 5).map((u) => (
                  <li key={u.document_import_id} className="flex flex-wrap items-baseline gap-x-2 border-t border-border py-1.5 first:border-t-0">
                    <span className="min-w-0 truncate">{u.file_name}</span>
                    <span className="text-meta text-muted-foreground">{formatDateTime(u.uploaded_at)}</span>
                    {u.summary.changed === 0 ? (
                      <span className="text-meta text-muted-foreground">No changes</span>
                    ) : (
                      <TextLink href={`/rfps/${rfp_id}/export/changes/${u.document_import_id}`} className={cn("text-meta", u.pending > 0 && "font-semibold")}>
                        {u.pending ? `${u.pending} to review` : `${u.accepted} of ${u.summary.changed} accepted`}
                      </TextLink>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      </StageColumns>

      <section aria-labelledby="s-crm-h" className="flex flex-col gap-3">
        <SectionHeading
          id="s-crm-h"
          title="CRM"
          meta={csv ? <FileLine event={csv} counts={countLocale(n(csv.metadata.row_count), "row")} inline /> : `${preview.rows.length} fields`}
          actions={
            <a href={`/rfps/${rfp_id}/export/crm`} download className={buttonVariants({ variant: "outline", size: "sm" })}>
              Download the CSV
            </a>
          }
        />
        <Quiet>The fields this app keeps on the RFP&rsquo;s CRM record. {preview.note} Once write-back is started on Settings › CRM, the sync writes them to the record itself; this CSV is for updating it by hand.</Quiet>
        <details className="group">
          <summary className="w-fit cursor-default rounded-xs text-table text-muted-foreground hover:text-foreground focus-visible:focus-ring">Show the {preview.rows.length} fields</summary>
          <Table frameClassName="border-t border-border" aria-label="CRM field preview">
            <TableHeader>
              <TableRow>
                <TableHead>Field</TableHead>
                <TableHead>Value here</TableHead>
                <TableHead hide="2xl">CRM field</TableHead>
                <TableHead hide="3xl">On conflict</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {preview.rows.map((row) => (
                <TableRow key={row.field}>
                  <TableRowHead className="whitespace-nowrap">{row.field}</TableRowHead>
                  <TableCell className="whitespace-normal text-pretty">{/^\d{4}-\d\d-\d\dT/.test(row.app_value) ? when(row.app_value) : label(row.app_value)}</TableCell>
                  <TableCell hide="2xl" className="text-muted-foreground">
                    {row.crm_module === "unmapped" ? "Unmapped" : row.crm_field === "unmapped" ? `${row.crm_module}, field not confirmed` : `${row.crm_module} · ${row.crm_field}`}
                  </TableCell>
                  <TableCell hide="3xl" className="text-muted-foreground">{row.conflict_policy.replace(/_/g, " ")}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </details>
      </section>
    </PageFrame>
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
