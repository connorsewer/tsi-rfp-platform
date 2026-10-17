import { countLocale } from "@/lib/format/count";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Quiet, Section } from "@/components/decide/section";
import { UploadCopy } from "@/components/export/upload-copy";
import { formatDateTime, formatDeadlineTime } from "@/components/rfp/dates";
import { rfpFrameForPage } from "@/lib/rfp/frame";
import { label } from "@/components/rfp/labels";
import { RailBlock, StageColumns } from "@/components/rfp/stage-columns";
import { Meter } from "@/components/tsi/meter";
import { PageFrame } from "@/components/tsi/page-header";
import { SectionKeys } from "@/components/tsi/section-keys";
import { TextLink } from "@/components/tsi/text-link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHead } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { getDb } from "@/lib/domain/db";
import { exportPage } from "@/lib/export/export-page";
import { packageExhibits, packageWords } from "@/lib/exhibits/package";
import { exhibitsOf } from "@/lib/exhibits/read";
import { takesWord } from "@/lib/export/takes-word";
import type { ExportEventRow } from "@/lib/export/paths";
import { uploadEditedCopy } from "./actions";
import { me } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { isClosed } from "@/lib/rfp/lifecycle";

/** What happens when the app and the CRM disagree on a field, in words (DESIGN.md: a person never reads an enum). */
const CONFLICT_WORDS: Record<string, string> = {
  human_resolution: "A person decides",
  latest_confirmed_source: "The latest confirmed value wins",
  no_silent_overwrite: "Never overwritten silently",
  unmapped: "Not mapped",
};

export const metadata = { title: "Export · Signet" };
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
function FileRow({ name, what, line, children }: { name: React.ReactNode; what: React.ReactNode; line?: React.ReactNode; children?: React.ReactNode }) {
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
  // Dates in the CRM preview read on the RFP header's clock, zone named.
  const frame = rfpFrameForPage(db, rfp_id);
  const when = (iso: string) => (frame ? formatDeadlineTime(iso, frame.rfp.submission_timezone, frame.deadlineSource) : formatDateTime(iso));

  const page = exportPage(db, rfp_id);
  if (!page) notFound();
  const { questionnaires, questions, open, undrafted, emptySlots, docx, filled, csv, preview, uploads, approvedCount, places } = page;
  // The Word copies and the filled workbooks are a writer's or a super admin's to take; a viewer reads the answers on the page.
  const word = takesWord((await me()).role);
  // D-238: the exhibits tied to a requirement go out with the response; the files that aren't pictures go beside the Word document.
  const exhibits = packageExhibits(db, rfp_id);
  const anyExhibits = exhibits.length > 0 || exhibitsOf(db, rfp_id).length > 0;
  // A closed RFP's export is a record to download from; nothing waits to be approved or uploaded.
  const closed = !!frame && isClosed(frame.rfp.lifecycle_state);
  const openHref = open > undrafted ? `/rfps/${rfp_id}/review/approve` : `/rfps/${rfp_id}/drafting${undrafted > 0 ? "?filter=todraft" : ""}`;

  const rail = (
    <>
      <RailBlock id="preflight-h" label={closed ? "When it closed" : "Before you export"}>
        {questions === 0 ? (
          <p className="text-title-sm font-semibold text-muted-foreground">No questions extracted yet</p>
        ) : (
          <>
            <p className="text-title-sm font-semibold tabular-nums">
              {approvedCount.toLocaleString()} of {countLocale(questions, "question")} approved
            </p>
            {!closed && <Meter value={approvedCount} max={questions} label="Questions approved" barClassName="w-full max-w-48" />}
            {!closed && emptySlots > 0 && <p className="text-table text-muted-foreground">{countLocale(emptySlots, "questionnaire cell")} would go out empty.</p>}
            {/* D-250: a place nobody has confirmed still goes out where it was suggested; the Word documents only leave out a place a person set. */}
            {!closed && places.toConfirm > 0 && (
              <p className="text-table text-pretty text-muted-foreground">
                {countLocale(places.toConfirm, "answer")} {places.toConfirm === 1 ? "goes" : "go"} somewhere other than Word on a suggestion nobody has confirmed.{" "}
                <TextLink href={`/rfps/${rfp_id}/requirements`}>Confirm on Requirements</TextLink>
              </p>
            )}
          </>
        )}
      </RailBlock>
      {/* While answers are open, the next act is approving them; once all are in, it is the buyer's file. */}
      <div className="flex flex-col items-start gap-2 border-t border-divider pt-4">
        {closed ? null : open > 0 ? (
          <Link href={openHref} className={buttonVariants({ variant: "default" })}>
            Open the {open.toLocaleString()} still to approve
          </Link>
        ) : (
          word && (
            <a href={`/rfps/${rfp_id}/export/word?copy=approved`} download className={buttonVariants({ variant: "default" })}>
              Download the Word document
            </a>
          )
        )}
        <p className="text-meta text-pretty text-muted-foreground">Every export is a new file, kept on the RFP&rsquo;s Activity. The buyer&rsquo;s originals are never edited, and the app never sends these files; a person does.</p>
      </div>
    </>
  );

  return (
    <PageFrame width="full">
      <SectionKeys
        acts={
          word
            ? [
                { key: "x", label: "Download the Word document", target: "#export-docx" },
                { key: "w", label: "Download a working copy to edit in Word", target: "#export-working" },
              ]
            : []
        }
      />
      <StageColumns rail={rail} railLabel="Pre-flight and the export">
        <div className="flex flex-col gap-card-gap">
          <Section n={1} id="s-docx" title="For the buyer" ev={docx ? `event:${docx.sequence}` : undefined}>
            <ul className="flex flex-col">
              <FileRow
                name="Word document"
                what={
                  <>
                    Approved answers in requirement order, with sources and checks. Anything still open is listed at the end under &ldquo;Not yet approved&rdquo;.
                    {places.leftOut > 0 && <> {countLocale(places.leftOut, "answer")} a person sent somewhere else {places.leftOut === 1 ? "is" : "are"} left out.</>}
                  </>
                }
                line={docx && <FileLine event={docx} counts={`${n(docx.metadata.approved_count)} approved, ${n(docx.metadata.not_yet_approved_count)} not yet approved`} />}
              >
                {word && (
                  <a id="export-docx" href={`/rfps/${rfp_id}/export/word?copy=approved`} download className={buttonVariants({ variant: "outline", size: "sm" })}>
                    Download .docx
                  </a>
                )}
              </FileRow>
              {(exhibits.length > 0 || anyExhibits) && (
                <FileRow name="Exhibits" what={exhibits.length ? packageWords(exhibits) : "No exhibits tied to questions yet. Tie one on the Exhibits page and it goes out with the response."}>
                  {word && exhibits.length > 0 && (
                    <a id="export-package" href={`/rfps/${rfp_id}/export/package`} download className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Download .zip
                    </a>
                  )}
                </FileRow>
              )}
              {/* D-250: exhibits the buyer collects as uploads go to them apart, so they aren't Word appendices. */}
              {places.uploads.length > 0 && (
                <FileRow name="Files we upload" what={<>Upload {places.uploads.length === 1 ? "this" : "these"} to the buyer separately; {places.uploads.length === 1 ? "it isn't" : "they aren't"} in the Word appendices: {places.uploads.map((u) => u.name).join(", ")}.</>} />
              )}
              {places.portal.length > 0 && (
                <FileRow name="Portal answers" what={<>The {countLocale(places.portal.length, "answer")} that {places.portal.length === 1 ? "goes" : "go"} in the buyer&rsquo;s portal, as plain text to copy into each field, with its length against any limit.</>}>
                  {word && (
                    <a id="export-portal" href={`/rfps/${rfp_id}/export/portal`} download className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Download .docx
                    </a>
                  )}
                </FileRow>
              )}
              {places.viaWord.length > 0 && questionnaires.length > 0 && (
                <FileRow
                  name="Word, then the buyer&rsquo;s spreadsheet"
                  what={<>{countLocale(places.viaWord.length, "answer")} {places.viaWord.length === 1 ? "is" : "are"} worked in Word first:</>}
                  line={
                    <ol className="text-meta list-decimal pl-5 text-pretty text-muted-foreground">
                      <li>Download {places.viaWord.length === 1 ? "its" : "their"} working copy, which names each answer&rsquo;s sheet and cell.</li>
                      <li>Upload the edited copy under For editing and accept the changes.</li>
                      <li>Download the spreadsheet below.</li>
                    </ol>
                  }
                >
                  {word && (
                    <a id="export-via-word" href={`/rfps/${rfp_id}/export/word?place=spreadsheet_via_word`} download className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Download working copy
                    </a>
                  )}
                </FileRow>
              )}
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
                    {word && (
                      <a href={`/rfps/${rfp_id}/export/questionnaire/${q.package_item_id}`} download className={buttonVariants({ variant: "outline", size: "sm" })}>
                        Download .xlsx
                      </a>
                    )}
                  </FileRow>
                );
              })}
            </ul>
            {questionnaires.length === 0 && !closed && (
              <Quiet>
                No questionnaire in the package. If the buyer sent a response workbook, add it on <TextLink href={`/rfps/${rfp_id}/package`}>Triage › Files and checks</TextLink>.
              </Quiet>
            )}
          </Section>

          <Section n={2} id="s-word" title="For editing">
            <ul className="flex flex-col">
              <FileRow name="Working copy" what="Every answer, drafts included, with a box for each one still unwritten. Edit it in Word, Track Changes on if you like, and upload it: each changed answer comes back to accept or reject.">
                {word && (
                  <>
                    <a id="export-working" href={`/rfps/${rfp_id}/export/word`} download className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Download .docx
                    </a>
                    {!closed && <UploadCopy size="sm" label="Upload edited copy" upload={uploadEditedCopy.bind(null, rfp_id)} />}
                  </>
                )}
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

          {/* Change 16: the CRM block is Section 3 in the same column, so its button ends where the others do. */}
          <Section n={3} id="s-crm" title="For the CRM">
            <ul className="flex flex-col">
              <FileRow
                name="CRM fields"
                what={<>The fields this app keeps on the RFP&rsquo;s CRM record. {preview.note} Once write-back is started on Settings › CRM, the sync writes them to the record itself; this CSV is for updating it by hand.</>}
                line={csv ? <FileLine event={csv} counts={countLocale(n(csv.metadata.row_count), "row")} /> : undefined}
              >
                <a href={`/rfps/${rfp_id}/export/crm`} download className={buttonVariants({ variant: "outline", size: "sm" })}>
                  Download the CSV
                </a>
              </FileRow>
            </ul>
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
                      <TableCell hide="3xl" className="text-muted-foreground">{CONFLICT_WORDS[row.conflict_policy] ?? "Not set"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </details>
          </Section>
        </div>
      </StageColumns>
    </PageFrame>
  );
}

