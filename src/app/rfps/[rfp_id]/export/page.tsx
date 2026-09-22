import { and, eq, like, or } from "drizzle-orm";
import { ActionButton } from "@/components/decide/action-button";
import { FillForm } from "@/components/export/fill-form";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { EmptyState, PageHeader, Panel } from "@/components/rfp/page-header";
import { getDb } from "@/lib/domain/db";
import { package_items } from "@/lib/domain/schema";
import { lastEvent } from "@/lib/export/paths";
import { zohoPreview } from "@/lib/export/zoho";
import { runDocxExport, runQuestionnaireFill, runZohoCsv } from "./actions";

export const metadata = { title: "Export · TSI RFX platform" };
export const dynamic = "force-dynamic";

const LABEL = "text-xs font-semibold uppercase text-muted-foreground";
const FOLDER = (rfp_id: string) => `data/exports/${rfp_id}/`;

export default async function ExportPage({ params }: PageProps<"/rfps/[rfp_id]">) {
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

  return (
    <>
      <PageHeader
        title="Export"
        lede="The Word response, the client's own questionnaire filled in place, and the Zoho preview. Every export is a new file; the originals are never edited. Nothing leaves this laptop."
      />

      <div className="grid gap-5">
        <Panel className="p-6">
          <h2 className="text-base font-semibold">Word document</h2>
          <p className="mt-1 mb-4 max-w-2xl text-pretty text-sm text-muted-foreground">
            Approved answers only, in requirement order, each with its sources, its confidence band and its governance checks. Everything
            still open is listed at the end under &ldquo;Not yet approved&rdquo;, so a reader sees the gaps rather than guessing at them.
          </p>
          <ActionButton
            rfpId={rfp_id}
            run={runDocxExport}
            label={docx ? "Export again" : "Export the Word document"}
            busyLabel="Writing the document…"
            variant={docx ? "outline" : "default"}
            hint={docx ? undefined : "Nothing has been exported yet."}
          />
          {docx && <FileLine event={docx} rfpId={rfp_id} counts={["approved_count", "not_yet_approved_count"]} names={["approved", "not yet approved"]} />}
        </Panel>

        <Panel className="p-6">
          <h2 className="text-base font-semibold">Questionnaire fill</h2>
          <p className="mt-1 mb-4 max-w-2xl text-pretty text-sm text-muted-foreground">
            Each approved answer is written into the cell its requirement names, as a value and never a formula. The client&apos;s
            formatting is kept. No other cell is touched, and every written cell is read back out of the saved file.
          </p>
          {questionnaires.length === 0 ? (
            <EmptyState title="No questionnaire in the package" body="Upload the response workbook on the package tab. Until then there is nothing to fill." />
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
              <FileLine event={filled} rfpId={rfp_id} counts={["cells_written"]} names={["cells written"]} />
              <CellList label="Cells written" items={(filled.metadata.cells as string[]) ?? []} empty="No cell was written." />
              <CellList
                label="Approved answers with no slot"
                items={(filled.metadata.unslotted as string[]) ?? []}
                empty="Every approved answer had a slot in the workbook."
              />
            </>
          )}
        </Panel>

        <Panel className="p-6">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">Zoho preview</h2>
              <p className="mt-1 max-w-2xl text-pretty text-sm text-muted-foreground">{preview.note}</p>
            </div>
            <ActionButton rfpId={rfp_id} run={runZohoCsv} label="Write the CSV" busyLabel="Writing the CSV…" variant="outline" hint={csv ? undefined : `Lands in ${FOLDER(rfp_id)}`} />
          </div>
          <div className="overflow-x-auto" role="region" aria-label="Zoho field preview" tabIndex={0}>
            <table className="w-full min-w-[46rem] border-collapse text-sm">
              <caption className="sr-only">Each field this tool would write to Zoho, with the app&apos;s value and the mapping from the field-map template.</caption>
              <thead>
                <tr className="border-b border-border text-left">
                  <th scope="col" className={`${LABEL} py-2 pr-4`}>Field</th>
                  <th scope="col" className={`${LABEL} py-2 pr-4`}>App value</th>
                  <th scope="col" className={`${LABEL} py-2 pr-4`}>Zoho field</th>
                  <th scope="col" className={`${LABEL} py-2 pr-4`}>On conflict</th>
                  <th scope="col" className={`${LABEL} py-2`}>Zoho value</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row) => (
                  <tr key={row.field} className="border-b border-border/60 align-top">
                    <td className="py-2 pr-4 font-semibold">{row.field}</td>
                    <td className="py-2 pr-4 text-pretty">{label(row.app_value)}</td>
                    <td className="py-2 pr-4 text-muted-foreground">
                      {row.zoho_module === "unmapped"
                        ? "Unmapped"
                        : row.zoho_field === "unmapped"
                          ? `${row.zoho_module} · field name not confirmed`
                          : `${row.zoho_module} · ${row.zoho_field}`}
                    </td>
                    <td className="py-2 pr-4 text-muted-foreground">{row.conflict_policy.replace(/_/g, " ")}</td>
                    <td className="py-2 text-muted-foreground">Unknown, no connection in the demo</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {csv && <FileLine event={csv} rfpId={rfp_id} counts={["row_count"]} names={["rows"]} />}
        </Panel>
      </div>
    </>
  );
}

/** What was written, when, and where to find it. Nothing here opens a file for you. */
function FileLine({
  event,
  rfpId,
  counts,
  names,
}: {
  event: { event_at: string; metadata: Record<string, unknown> };
  rfpId: string;
  counts: string[];
  names: string[];
}) {
  return (
    <dl className="mt-4 grid gap-x-8 gap-y-2 border-t border-border pt-4 text-sm sm:grid-cols-3">
      <div>
        <dt className={LABEL}>Last file</dt>
        <dd className="mt-0.5 break-all font-semibold">{String(event.metadata.path ?? "—")}</dd>
      </div>
      <div>
        <dt className={LABEL}>Written</dt>
        <dd className="mt-0.5 font-semibold">{formatDateTime(event.event_at)}</dd>
      </div>
      <div>
        <dt className={LABEL}>Counts</dt>
        <dd className="mt-0.5 font-semibold tabular-nums">
          {counts.map((key, i) => `${event.metadata[key] ?? 0} ${names[i]}`).join(" · ")}
        </dd>
      </div>
      <div className="sm:col-span-3">
        <dt className={LABEL}>Folder</dt>
        <dd className="mt-0.5 break-all text-muted-foreground">{FOLDER(rfpId)}</dd>
      </div>
    </dl>
  );
}

function CellList({ label, items, empty }: { label: string; items: string[]; empty: string }) {
  return (
    <div className="mt-4">
      <p className={LABEL}>{label}</p>
      {items.length === 0 ? (
        <p className="mt-1 text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="mt-1 grid gap-1 text-sm">
          {items.map((item) => (
            <li key={item} className="tabular-nums">{item}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
