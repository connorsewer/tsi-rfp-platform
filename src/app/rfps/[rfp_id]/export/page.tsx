import { countLocale } from "@/lib/format/count";
import { NOTHING_OPEN } from "@/lib/rfp/open-work-lines";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { Quiet, Section } from "@/components/decide/section";
import { UploadCopy } from "@/components/export/upload-copy";
import { formatDateTime, formatDeadlineTime } from "@/components/rfp/dates";
import { rfpFrameForPage } from "@/lib/rfp/frame";
import { label } from "@/components/rfp/labels";
import { RailBlock, StageColumns } from "@/components/rfp/stage-columns";
import { PageFrame } from "@/components/tsi/page-header";
import { SectionKeys } from "@/components/tsi/section-keys";
import { TextLink } from "@/components/tsi/text-link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHead } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { getDb } from "@/lib/domain/db";
import { exportPage } from "@/lib/export/export-page";
import { wordCounts } from "@/lib/export/docx";
import { cookies } from "next/headers";
import { EXPORT_NOTICES, exportNotice, REFUSAL_COOKIE, refusalWords, WORKBOOK_MISSING } from "@/lib/export/source-stored";
import { ExportNotice } from "@/components/export/export-notice";
import { whereItGoes } from "@/lib/exhibits/separate-files";
import { takesWord } from "@/lib/export/takes-word";
import type { ExportEventRow } from "@/lib/export/paths";
import { bringBackFromExcel, uploadEditedCopy } from "./actions";
import { suggestMarksAction } from "../drafting/actions";
import { SuggestMarks } from "@/components/export/suggest-marks";
import { seesRfpEdits } from "@/lib/shell/who-can";
import { suggestCostUsd } from "@/lib/write/suggested-mark-run";
import { usdFine } from "@/lib/format/money";
import { ExcelWork } from "@/components/export/excel-work";
import { count } from "@/lib/format/count";
import { me } from "@/lib/shell/me";
import { buildProposal, placeholderField } from "@/lib/export/proposal/build";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { isClosed } from "@/lib/rfp/lifecycle";
import { InfoTip } from "@/components/tsi/info-tip";
import { exportPrimary, sendPage } from "@/lib/export/send-page";
import { REVIEW_COPY, TEAM_CARD, WORKING_COPY } from "@/lib/export/copy-names";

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
function FileRow({ name, what, tip, line, children }: { name: React.ReactNode; what?: React.ReactNode; tip?: string; line?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-t border-border py-3 first:border-t-0 first:pt-0">
      <span className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">
        <span className="flex items-center gap-1 text-table font-semibold break-words">
          {name}
          {/* Rule 17: one line below; what more there is to say is a Tip beside the name. */}
          {tip && (
            <InfoTip label={`More about ${typeof name === "string" ? name : "this file"}`} text={tip} className="font-normal" />
          )}
        </span>
        {what && <span className="text-meta text-pretty text-muted-foreground">{what}</span>}
        {line}
      </span>
      {/* On a narrow pane the acts take their own line and wrap there, so a long label never pushes the last one off the page. */}
      <span className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{children}</span>
    </li>
  );
}

const n = (v: unknown) => Number(v ?? 0);
const wordLine = (c: { answers: number; approved: number; unanswered: number | null }) => [countLocale(c.answers, "answer"), `${c.approved.toLocaleString()} approved`, c.unanswered === null ? null : `${c.unanswered.toLocaleString()} with no answer`].filter(Boolean).join(", ");

/**
 * docs/ui/pages/submit.md (WO-UI-26). Submit › Export: a pre-flight line, the response files
 * (the Word document and each questionnaire, filled as it downloads), the working copy that comes
 * back from Word, and the CRM CSV. Every export is a new file, reused while its inputs are
 * unchanged; nothing is written to the CRM (rule 8).
 */
export default async function ExportPage({ params, searchParams }: PageProps<"/rfps/[rfp_id]/export">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  // D-431: a download that could not be made came back here to say why.
  const notice = exportNotice((await searchParams).notice);
  const refusal = notice === "workbook_refused" ? refusalWords((await cookies()).get(REFUSAL_COOKIE)?.value) : undefined;
  const db = getDb();
  // Dates in the CRM preview read on the RFP header's clock, zone named.
  const frame = rfpFrameForPage(db, rfp_id);
  const when = (iso: string) => (frame ? formatDeadlineTime(iso, frame.rfp.submission_timezone, frame.deadlineSource) : formatDateTime(iso));

  const page = exportPage(db, rfp_id);
  if (!page) notFound();
  const { questionnaires, questions, undrafted, marks, emptyFields, docx, filled, copyOut, csv, preview, uploads, approvedCount, places, separate } = page;
  // The Word copies and the filled workbooks are a writer's or a super admin's to take; a viewer reads the answers on the page.
  const word = takesWord((await me()).role);
  const canWrite = marks.to_suggest > 0 && (await seesRfpEdits(db, rfp_id));
  const perMark = canWrite ? await suggestCostUsd(db, rfp_id) : null;
  // D-419: the files that go apart from the Word response, each under the name the proposal lists it by.
  const withFile = separate.filter((l) => l.file_name);
  const toChoose = separate.length - withFile.length;
  // A closed RFP's export is a record to download from; nothing waits to be approved or uploaded.
  const closed = !!frame && isClosed(frame.rfp.lifecycle_state);
  // D-251: the branded proposal's file is here with the others; its look and fields stay on Draft › Proposal. D-545: it is open at every stage.
  // D-263: the download stays open, and says how many fields the file would still show as a [bracket]; Draft › Proposal names them.
  // A proposal that can't be filled (a template error) leaves the line as it was rather than break Export; its download says why.
  const proposalLeft = frame && !closed ? await buildProposal(db, rfp_id).then((b) => [...new Set(b.unfilled.map((p) => placeholderField(p).label))], () => []) : [];
  // S5a, D-545: what is still open before the send, each with its place; the acts that follow it stay on Checklist (Signet never sends).
  const send = closed ? null : sendPage(db, rfp_id);
  const checklistHref = `/rfps/${rfp_id}/submission`;
  const primary = exportPrimary(send);

  // S5a: an open RFP's Export leads with what is still open, so it has no rail; the lines the open list does not say sit under it.
  const hasNotes = places.toConfirm > 0 || places.placedBySignet > 0 || marks.unmarked > 0 || marks.no_cost > 0 || emptyFields > 0;
  const sendNotes = (
    <>
      {/* D-250: a place nobody has confirmed still goes out where it was suggested; the Word documents only leave out a place a person set. */}
      {places.toConfirm > 0 && (
        <Quiet>
          {countLocale(places.toConfirm, "answer")} {places.toConfirm === 1 ? "goes" : "go"} somewhere other than Word on a suggestion nobody has confirmed.{" "}
          <TextLink inline href={`/rfps/${rfp_id}/requirements`}>Confirm on Requirements</TextLink>
        </Quiet>
      )}
      {/* Item 4 S2: a record of what Signet placed outside Word, so the team can look before export. Never a stop. */}
      {places.placedBySignet > 0 && (
        <Quiet>
          {countLocale(places.placedBySignet, "answer")} {places.placedBySignet === 1 ? "goes" : "go"} outside Word, placed by Signet.{" "}
          <TextLink inline href={`/rfps/${rfp_id}/requirements`}>See them on Requirements</TextLink>
        </Quiet>
      )}
      {/* D-451: the buyer's X columns. Neither line blocks the download. */}
      {marks.unmarked > 0 && (
        <Quiet>
          {countLocale(marks.unmarked, "row")} in the buyer&apos;s spreadsheet {marks.unmarked === 1 ? "has" : "have"} no mark.
          {marks.suggested > 0 && ` Signet suggests a mark for ${marks.suggested === marks.unmarked && marks.unmarked > 1 ? "all of them" : `${marks.suggested} of them`} on Draft.`} A row with no mark goes out with its mark cells empty.
          {canWrite && marks.to_suggest > 0 && (
            <>
              {" "}
              <SuggestMarks rfpId={rfp_id} rows={marks.to_suggest} cost={perMark ? `(about ${usdFine(perMark * marks.to_suggest)}).` : null} suggest={suggestMarksAction} />
            </>
          )}
        </Quiet>
      )}
      {marks.no_cost > 0 && (
        <Quiet>
          {countLocale(marks.no_cost, "row")} {marks.no_cost === 1 ? "has" : "have"} a mark but no additional cost answer. An empty answer leaves that cell empty.
        </Quiet>
      )}
      {/* D-563: the cells beside an answer, such as a second reference. Never blocks the download. */}
      {emptyFields > 0 && (
        <Quiet>
          {countLocale(emptyFields, "row")} in the buyer&apos;s spreadsheet {emptyFields === 1 ? "has" : "have"} a cell beside the answer with nothing in it. An empty cell goes out as the buyer sent it.
        </Quiet>
      )}
    </>
  );
  // A closed RFP's export is a record: the rail says what went out, and that Signet never sent it.
  const rail = send ? null : (
    <>
      <RailBlock id="preflight-h" label="When it closed">
        {questions === 0 ? (
          <p className="text-table font-semibold text-muted-foreground">No questions extracted yet</p>
        ) : (
          /* X-12 (PR 6): a side card's first line is a value at 600, not the page's lead. */
          <p className="text-table font-semibold tabular-nums">
            {approvedCount.toLocaleString()} of {countLocale(questions, "question")} approved
          </p>
        )}
      </RailBlock>
      {/* The AI never submits. A closed RFP has no Sending section, so the line stays here. */}
      <p className="border-t border-divider pt-4 text-meta text-pretty text-muted-foreground">Signet never sends files. A person does.</p>
    </>
  );

  return (
    <PageFrame width="full">
      {notice && <ExportNotice text={refusal ?? EXPORT_NOTICES[notice]} />}
      <SectionKeys
        acts={
          word
            ? [
                { key: "x", label: REVIEW_COPY.download, target: "#export-docx" },
                { key: "w", label: WORKING_COPY.download, target: "#export-working" },
              ]
            : []
        }
      />
      <StageColumns rail={rail} railLabel="Checks before export, and the export">
        <div className="flex flex-col gap-card-gap">
          {send && (
            <Section id="s-stops" title={send.ready ? NOTHING_OPEN : `${countLocale(send.stops.length, "thing")} still open before the send.`}>
              {/* Clear and with no notes, the title is the whole card (Design). */}
              {(!send.ready || hasNotes) && (
                <>
                  {!send.ready && (
                    <ul className="flex flex-col">
                      {send.stops.map((stop) => (
                        <li key={stop.key} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-t border-border py-2 text-table first:border-t-0 first:pt-0">
                          <span className="min-w-0 flex-1 basis-64 text-pretty">{stop.problem}</span>
                          {stop.place && <TextLink href={stop.place.href} className="shrink-0">{stop.place.words}</TextLink>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {sendNotes}
                </>
              )}
            </Section>
          )}
          <Section id="s-docx" title="For the buyer">
            <ul className="flex flex-col">
              {frame && (
                <FileRow
                  name="Branded proposal"
                  tip="Set the template, cover and fields on Draft › Proposal; the file here is built from them."
                  line={
                    proposalLeft.length > 0 ? (
                      <p className="text-meta text-pretty">
                        {countLocale(proposalLeft.length, "field")} {proposalLeft.length === 1 ? "is still a [bracket]" : "are still [brackets]"} in the file.{" "}
                        <TextLink inline href={`/rfps/${rfp_id}/drafting/proposal`}>Fill them in on Draft › Proposal</TextLink>
                      </p>
                    ) : (
                      <TextLink href={`/rfps/${rfp_id}/drafting/proposal`} className="w-fit text-meta">Set up the proposal</TextLink>
                    )
                  }
                >
                  {word && (
                    <a id="export-proposal" href={`/rfps/${rfp_id}/drafting/proposal/file`} download className={buttonVariants({ variant: primary === "download" ? "default" : "outline", size: "sm" })}>
                      Download branded .docx
                    </a>
                  )}
                </FileRow>
              )}
              {separate.length > 0 && (
                <FileRow
                  name="Separate files"
                  what={`${countLocale(withFile.length, "file")}${toChoose ? `, ${toChoose.toLocaleString()} still to choose` : ""}.`}
                  tip="Each one goes to the buyer apart from the Word response, under the name the branded proposal lists it by."
                  line={
                    <Table className="mt-1" aria-label="Separate files and where each one goes">
                      <TableHeader>
                        <TableRow>
                          <TableHead>Name</TableHead>
                          <TableHead>Where it goes</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {separate.map((l) => (
                          <TableRow key={l.required_artifact_id ?? l.title}>
                            <TableCell className="break-words">{l.file_name ?? l.title}</TableCell>
                            <TableCell>
                              {l.file_name ? (
                                whereItGoes(l)
                              ) : (
                                <span className="flex flex-wrap items-baseline gap-x-2">
                                  <span className="text-muted-foreground">No file yet</span>
                                  {word && !closed && <TextLink inline href={`/rfps/${rfp_id}/plan#forms-h`}>Choose its file</TextLink>}
                                </span>
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  }
                >
                  {word && withFile.length > 0 && (
                    <a id="export-package" href={`/rfps/${rfp_id}/export/package`} download className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Download .zip
                    </a>
                  )}
                </FileRow>
              )}
              {places.portal.length > 0 && (
                <FileRow name="Portal answers" what={`${countLocale(places.portal.length, "answer")} as plain text to copy into the buyer’s portal.`} tip="Each answer with its length against any limit.">
                  {word && (
                    <a id="export-portal" href={`/rfps/${rfp_id}/export/portal`} download className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Download the portal answers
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
                      <li>Upload the edited copy under {TEAM_CARD} and accept the changes.</li>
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
                    tip="The buyer’s formatting is kept."
                    what={q.stored ? undefined : WORKBOOK_MISSING}
                    line={
                      q.stored && f && (
                        <FileLine
                          event={f}
                          counts={[
                            countLocale(n(f.metadata.cells_written), "cell") + " filled",
                            Array.isArray(f.metadata.unslotted) && f.metadata.unslotted.length > 0 ? `${f.metadata.unslotted.length} ${f.metadata.unslotted.length === 1 ? "answer has" : "answers have"} no cell and ${f.metadata.unslotted.length === 1 ? "is" : "are"} in the Word document` : null,
                          ]
                            .filter(Boolean)
                            .join(", ")}
                        />
                      )
                    }
                  >
                    {word && q.stored && (
                      <>
                        {!closed && <ExcelWork href={`/rfps/${rfp_id}/export/questionnaire/${q.package_item_id}?copy=working`} upload={bringBackFromExcel.bind(null, rfp_id, q.package_item_id)} copyOut={copyOut.has(q.package_item_id)} />}
                        <a href={`/rfps/${rfp_id}/export/questionnaire/${q.package_item_id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                          Download .xlsx
                        </a>
                      </>
                    )}
                  </FileRow>
                );
              })}
            </ul>
            {questionnaires.length === 0 && !closed && (
              <Quiet>
                No questionnaire in the package. If the buyer sent a response workbook, add it on <TextLink inline href={`/rfps/${rfp_id}/package`}>Triage › Files and checks</TextLink>.
              </Quiet>
            )}
          </Section>

          {send && (
            <Section id="s-send" title="Sending">
              {/* The AI never submits: the one state line the page keeps. */}
              <p className="text-table text-pretty text-muted-foreground">Signet never sends files. A person does.</p>
              {send.received ? (
                <p className="text-table text-pretty">
                  The receipt is on record. <TextLink inline href={checklistHref}>Open Checklist</TextLink>
                </p>
              ) : send.authorized || primary === "went_out" ? (
                // D-650 (X-59): past the due day the receipt leads; Authorize stays beside it as a record (D-545).
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <Link href={`${checklistHref}#s-receipt`} className={cn(buttonVariants({ variant: primary === "went_out" ? "default" : "outline", size: "sm" }), "w-fit")}>It went out</Link>
                  {!send.authorized && (
                    <Link href={`${checklistHref}#s-authorize`} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "w-fit")}>
                      Authorize the submission
                    </Link>
                  )}
                </div>
              ) : (
                // D-545: authorizing in Signet is a record, never a step the send waits on; a receipt can be recorded without one.
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  {/* Rule 8: Signet never sends, so the press names the record it makes. */}
                  {send.ready && <p className="w-full text-table text-pretty">Ready to send.</p>}
                  <Link href={`${checklistHref}#s-authorize`} className={cn(buttonVariants({ variant: primary === "authorize" ? "default" : "outline", size: "sm" }), "w-fit")}>
                    Authorize the submission
                  </Link>
                  <TextLink href={`${checklistHref}#s-receipt`}>It already went out</TextLink>
                </div>
              )}
            </Section>
          )}

          {/* D-581: the team's copies (to review and to edit) and the CRM file come after the send, out of its way. */}
          <Section id="s-word" title={TEAM_CARD} ev={docx ? `event:${docx.sequence}` : undefined}>
            <ul className="flex flex-col">
              <FileRow
                name={REVIEW_COPY.name}
                what={
                  <>
                    {REVIEW_COPY.line}
                    {undrafted > 0 && <> {countLocale(undrafted, "question")} with no answer yet {undrafted === 1 ? "is" : "are"} listed at the end.</>}
                    {places.leftOut > 0 && <> {countLocale(places.leftOut, "answer")} that {places.leftOut === 1 ? "goes" : "go"} somewhere else {places.leftOut === 1 ? "is" : "are"} left out.</>}
                  </>
                }
                tip="Each question’s latest answer in requirement order, with sources and checks. Each answer says if it is approved. Questions with no answer yet are listed at the end."
                line={docx && <FileLine event={docx} counts={wordLine(wordCounts(docx.metadata))} />}
              >
                {word && (
                  <a id="export-docx" href={`/rfps/${rfp_id}/export/word?copy=approved`} download className={buttonVariants({ variant: "outline", size: "sm" })}>
                    {REVIEW_COPY.download}
                  </a>
                )}
              </FileRow>
              <FileRow name={WORKING_COPY.name}
                tip="Turn Track Changes on if you like. Each changed answer comes back to accept or reject. A box marks each answer still unwritten.">
                {word && (
                  <>
                    <a id="export-working" href={`/rfps/${rfp_id}/export/word`} download className={buttonVariants({ variant: "outline", size: "sm" })}>
                      {WORKING_COPY.download}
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
                    {u.summary.changed === 0 && !u.summary.excel?.marks?.length ? (
                      <span className="text-meta text-muted-foreground">No changes</span>
                    ) : (
                      <TextLink href={`/rfps/${rfp_id}/export/changes/${u.document_import_id}`} className={cn("text-meta", u.pending > 0 && "font-semibold")}>
                        {/* D-593: a copy that brought back only marks links to them. */}
                        {u.summary.changed === 0 ? count(u.summary.excel!.marks!.length, "mark") + " in the file" : u.pending ? `${u.pending} to review` : `${u.accepted} of ${u.summary.changed} accepted`}
                      </TextLink>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          {/* Change 16: the CRM block is Section 3 in the same column, so its button ends where the others do. */}
          <Section id="s-crm" title="For the CRM">
            <ul className="flex flex-col">
              <FileRow
                name="CRM fields"
                what={preview.note}
                tip="Once write-back is started on Settings › CRM, the sync writes them to the record itself."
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

