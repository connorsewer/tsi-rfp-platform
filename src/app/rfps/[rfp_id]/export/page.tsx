import Link from "next/link";
import { and, eq, like, or } from "drizzle-orm";
import { ActionButton } from "@/components/decide/action-button";
import { Quiet, Section } from "@/components/decide/section";
import { FillForm } from "@/components/export/fill-form";
import { UploadCopy } from "@/components/export/upload-copy";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { SectionKeys } from "@/components/tsi/section-keys";
import { buttonVariants } from "@/components/ui/button";
import { getDb } from "@/lib/domain/db";
import { package_items } from "@/lib/domain/schema";
import { lastEvent, type ExportEventRow } from "@/lib/export/paths";
import { documentImportsFor } from "@/lib/export/upload";
import { zohoPreview } from "@/lib/export/zoho";
import { runQuestionnaireFill, runZohoCsv, uploadEditedCopy } from "./actions";

export const metadata = { title: "Export · TSI RFX" };
export const dynamic = "force-dynamic";

const FOLDER = (rfp_id: string) => `data/exports/${rfp_id}/`;
const TH = "border-b border-border py-1.5 pr-3 text-left text-xs font-normal whitespace-nowrap text-muted-foreground";
const TD = "border-b border-border py-1.5 pr-3 align-top";

/** What was written, when, and where. Nothing here opens a file for you. */
function FileLine({ event, counts }: { event: ExportEventRow; counts: string }) {
  return (
    <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
      <dt className="text-xs text-muted-foreground">Last file</dt>
      <dd className="min-w-0 font-mono text-xs break-all">{String(event.metadata.path ?? "Not recorded")}</dd>
      <dt className="text-xs text-muted-foreground">Written</dt>
      <dd>
        {formatDateTime(event.event_at)} · {counts} ·{" "}
        <Link href={`?ev=event:${event.sequence}`} scroll={false} className="text-link underline decoration-link/40 underline-offset-2 hover:decoration-link">
          Open event
        </Link>
      </dd>
    </dl>
  );
}

function CellList({ title, items, empty }: { title: string; items: string[]; empty: string }) {
  return (
    <div className="flex flex-col gap-1 text-[13px]">
      <p className="text-xs text-muted-foreground">{title}</p>
      {items.length === 0 ? <Quiet>{empty}</Quiet> : <p className="font-mono text-xs text-pretty">{items.join(", ")}</p>}
    </div>
  );
}

const n = (v: unknown) => Number(v ?? 0);

/**
 * docs/ui/pages/submit.md (WO-UI-26). Submit › Export: the Word document, the working copy
 * that comes back from Word, the questionnaire fill and the Zoho preview, one column. Every export is a new file; nothing leaves this
 * laptop and nothing is written to Zoho (rule 8).
 */
export default async function ExportPage({ params }: PageProps<"/rfps/[rfp_id]/export">) {
  const { rfp_id } = await params;
  const db = getDb();

  const questionnaires = db
    .select()
    .from(package_items)
    .where(and(eq(package_items.rfp_id, rfp_id), or(eq(package_items.document_type, "questionnaire"), like(package_items.original_filename, "%.xlsx"))))
    .all();

  const docx = lastEvent(db, rfp_id, "export.docx_created");
  const filled = lastEvent(db, rfp_id, "export.xlsx_filled");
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
      <p className="text-[13px] text-pretty text-muted-foreground">Every export is a new file, and the Word document and questionnaire are also kept in {FOLDER(rfp_id)}; the originals are never edited. Nothing is sent anywhere.</p>

      <div className="rounded-md border border-border bg-surface px-3">
        <Section n={1} id="s-docx" title="Word document" ev={docx ? `event:${docx.sequence}` : undefined}>
          <Quiet>Approved answers only, in requirement order, with sources and checks. Everything still open is listed at the end under &ldquo;Not yet approved&rdquo;.</Quiet>
          <div>
            <a id="export-docx" href={`/rfps/${rfp_id}/export/word?copy=approved`} download className={buttonVariants({ variant: docx ? "outline" : "default" })}>
              Download the Word document
            </a>
          </div>
          {docx && <FileLine event={docx} counts={`${n(docx.metadata.approved_count)} approved, ${n(docx.metadata.not_yet_approved_count)} not yet approved`} />}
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
                    <Link href={`/rfps/${rfp_id}/export/changes/${u.document_import_id}`} className="text-xs text-link underline decoration-link/40 underline-offset-2 hover:decoration-link">
                      {u.pending ? `${u.pending} to review` : `${u.accepted} of ${u.summary.changed} accepted`}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section n={3} id="s-fill" title="Questionnaire" ev={filled ? `event:${filled.sequence}` : undefined}>
          <Quiet>Each approved answer goes into the cell its requirement names, as a value. The client&rsquo;s formatting is kept and no other cell is touched.</Quiet>
          {questionnaires.length === 0 ? (
            <Quiet>
              No questionnaire in the package. Upload the response workbook on{" "}
              <Link href={`/rfps/${rfp_id}/package`} className="text-link underline underline-offset-2">
                Package › Files
              </Link>
              .
            </Quiet>
          ) : (
            <FillForm
              rfpId={rfp_id}
              items={questionnaires.map((q) => ({ package_item_id: q.package_item_id, name: q.original_filename ?? q.normalized_display_name }))}
              submit={runQuestionnaireFill}
              hint={filled ? undefined : "Nothing has been filled yet."}
            />
          )}
          {filled && (
            <>
              <FileLine event={filled} counts={`${n(filled.metadata.cells_written)} cells written`} />
              <CellList title="Cells written" items={(filled.metadata.cells as string[]) ?? []} empty="No cell was written." />
              <CellList title="Approved answers with no slot" items={(filled.metadata.unslotted as string[]) ?? []} empty="Every approved answer had a slot in the workbook." />
            </>
          )}
        </Section>

        <Section n={4} id="s-zoho" title="Zoho preview" ev={csv ? `event:${csv.sequence}` : undefined}>
          <Quiet>{preview.note}</Quiet>
          <div className="overflow-x-auto" role="region" aria-label="Zoho field preview" tabIndex={0}>
            <table className="w-full min-w-[34rem] border-separate border-spacing-0 text-[13px]">
              <thead>
                <tr>
                  <th scope="col" className={TH}>
                    Field
                  </th>
                  <th scope="col" className={TH}>
                    App value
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
          <Quiet>Zoho value: unknown, no connection in the demo.</Quiet>
          <div>
            <ActionButton rfpId={rfp_id} run={runZohoCsv} label="Write the CSV" busyLabel="Writing the CSV" failure="The export didn’t run" variant="outline" hint={csv ? undefined : "Preview and CSV only. Nothing is written to Zoho."} />
          </div>
          {csv && <FileLine event={csv} counts={`${n(csv.metadata.row_count)} rows`} />}
        </Section>
      </div>
    </div>
  );
}
