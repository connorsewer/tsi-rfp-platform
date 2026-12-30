import { wholeDocument } from "@/lib/write/document-link";
import { TextLink } from "@/components/tsi/text-link";
import { notFound } from "next/navigation";
import { WordChanges } from "@/components/exhibits/word-pictures";
import { picturesOf } from "@/lib/exhibits/word-pictures";
import { formatDateTime } from "@/components/rfp/dates";
import { Card } from "@/components/tsi/card";
import { getDb } from "@/lib/domain/db";
import { changesView } from "@/lib/export/changes-view";
import {
  acceptApproveRfpChange,
  clearSheetMarkAction,
  decideRfpChange,
  markSheetAction,
  placeChangeAction,
  placeFactAction,
} from "../../../drafting/actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { rfp_opportunities } from "@/lib/domain/schema";
import { readWordExtras, type WordExtras } from "@/lib/export/word-extras";
import { rfpKnownWords } from "@/lib/export/upload-lines";
import { count } from "@/lib/format/count";
import { fromWordLine } from "@/lib/comments/word";
import { ExcelListed } from "@/components/export/excel-listed";
import { ExcelMarks } from "@/components/export/excel-marks";
import { marksBackView } from "@/lib/export/marks-back";
import { seesRfpEdits } from "@/lib/shell/who-can";
import { excelCopyOutcome, excelGroups } from "@/lib/export/upload-lines";
import { broughtBeforeOf } from "@/lib/export/excel-back";
import { rowNamesFor } from "@/lib/extract/row-name";

export const metadata = { title: "Changes from Word · Signet" };
export const dynamic = "force-dynamic";

/** The changes an edited working copy proposes for this RFP's answers, each accepted or rejected on its own. */
export default async function RfpChangesPage({
  params,
}: PageProps<"/rfps/[rfp_id]/export/changes/[import_id]">) {
  await showViewerTimes();
  const { rfp_id, import_id } = await params;
  const db = getDb();
  const view = changesView(db, import_id);
  if (!view || view.import.rfp_id !== rfp_id) notFound();
  // D-505: an Excel copy lists what did not come back; Word's loose words and letter comments are Word's.
  const excel =
    view.import.kind === "excel" ? view.import.summary.excel : undefined;
  const extras = excel ? null : await alsoInFile(view.import.file_path, rfp_id);
  // An edit an earlier bring-back already proposed: where it stands now, so the page links to where it waits.
  const before = excel ? excelGroups(excel).before : [];
  const broughtBefore = broughtBeforeOf(
    db,
    rfp_id,
    before.flatMap((i) => (i.proposed_change_id ? [i.proposed_change_id] : [])),
  );
  // D-204: the file's comments are on their threads now, so here they are a count, not a list.
  const fromWord = fromWordLine(view.import.summary.comments);
  // D-233: the pictures that differ from the answers' graphics, beside the words.
  const pictures = picturesOf(db, import_id);
  const marksBack = excel ? marksBackView(db, rfp_id, excel) : [];
  const canWrite = marksBack.length > 0 && (await seesRfpEdits(db, rfp_id));
  return (
    <div className="flex max-w-[76ch] flex-col gap-4">
      {/* The RFP header owns the page's h1; the file is this card's title. */}
      <Card
        id="from-file-h"
        title={<>Changes from {view.import.file_name}</>}
        actions={
          <TextLink inline href={`/rfps/${rfp_id}/export#s-word`}>
            Back to Export
          </TextLink>
        }
        bodyClassName="flex flex-col gap-1 p-4 text-table text-pretty text-muted-foreground"
      >
        {excel ? (
          <p>
            Brought back by {view.import.uploaded_by_name}{" "}
            {formatDateTime(view.import.uploaded_at)} ·{" "}
            {
              excelCopyOutcome(rfp_id, {
                ok: true,
                document_import_id: import_id,
                found: view.import.summary.found,
                unchanged: view.import.summary.unchanged,
                changed: view.import.summary.changed,
                excel,
              }).message
            }
          </p>
        ) : (
          <p>
            Uploaded by {view.import.uploaded_by_name}{" "}
            {formatDateTime(view.import.uploaded_at)} ·{" "}
            {view.import.summary.found}{" "}
            {view.import.summary.found === 1 ? "answer" : "answers"}
            {view.import.summary.lines
              ? ` and ${view.import.summary.lines} ${view.import.summary.lines === 1 ? "proposal line" : "proposal lines"}`
              : ""}{" "}
            in the file, {view.import.summary.unchanged} unchanged
          </p>
        )}
        {/* A file with no edits says so here, not as a list's lone line under the card. */}
        {view.rows.length === 0 && pictures.length === 0 && before.length === 0 && marksBack.length === 0 && (
          <p>Nothing in it changes an answer.</p>
        )}
        {fromWord && (
          <p>
            {fromWord}.{" "}
            <TextLink inline href={wholeDocument(rfp_id)}>
              Read them on the Document
            </TextLink>
          </p>
        )}
      </Card>
      {/* D-593: marks a person changed in the copy, each used only when a person presses. */}
      {marksBack.length > 0 && (
        <ExcelMarks
          rfpId={rfp_id}
          marks={marksBack}
          canWrite={canWrite}
          mark={markSheetAction}
          clear={clearSheetMarkAction}
        />
      )}
      {excel && (
        <ExcelListed
          rfpId={rfp_id}
          excel={excel}
          before={broughtBefore}
          labels={labelsOf(
            excel.items.flatMap((i) =>
              i.requirement_id ? [i.requirement_id] : [],
            ),
          )}
        />
      )}
      {extras && extras.loose.length > 0 && (
        <AlsoInFile rfpId={rfp_id} extras={extras} />
      )}
      {extras && extras.letterComments.length > 0 && (
        <LetterComments comments={extras.letterComments} />
      )}
      <WordChanges
        rfpId={rfp_id}
        importId={import_id}
        pictures={pictures}
        rows={view.rows}
        decide={decideRfpChange.bind(null, rfp_id)}
        acceptApprove={acceptApproveRfpChange.bind(null, rfp_id)}
        place={placeChangeAction.bind(null, rfp_id)}
        placeFact={placeFactAction.bind(null, rfp_id)}
      />
    </div>
  );
}

/** Each question's name, as every page names it (D-585). */
function labelsOf(ids: string[]): Map<string, string> {
  return rowNamesFor(getDb(), ids);
}

/** Writer view W3: the file's words outside the answer boxes, read from the file as uploaded. */
async function alsoInFile(
  file_path: string,
  rfp_id: string,
): Promise<
  | (Pick<WordExtras, "loose"> & {
      labels: Map<string, string>;
      letterComments: WordExtras["comments"];
    })
  | null
> {
  const db = getDb();
  const rfp = db
    .select()
    .from(rfp_opportunities)
    .where(eq(rfp_opportunities.rfp_id, rfp_id))
    .get();
  const file = path.join(process.cwd(), file_path);
  if (!rfp || !fs.existsSync(file)) return null;
  const bytes = fs.readFileSync(file);
  const extras = await readWordExtras(
    bytes,
    await rfpKnownWords(db, rfp, bytes),
  ).catch(() => null);
  // D-414: comments on the cover and the letter land on no answer, so they are read here, from the file.
  const letterComments = extras?.comments.filter((c) => c.letter) ?? [];
  if (!extras || (!extras.loose.length && !letterComments.length)) return null;
  const ids = extras.loose.map((l) => l.after).filter((x): x is string => !!x);
  return {
    loose: extras.loose,
    labels: rowNamesFor(db, ids),
    letterComments,
  };
}

/** Nothing a person wrote in Word is dropped: their loose paragraphs, by the answer they follow, to work in or leave. */
function AlsoInFile({
  rfpId,
  extras,
}: {
  rfpId: string;
  extras: Pick<WordExtras, "loose"> & { labels: Map<string, string> };
}) {
  const at = (id: string | null) => (id ? extras.labels.get(id) : undefined);
  const answer = (id: string | null, words: string) => {
    const label = at(id);
    return label && id ? (
      <TextLink
        inline
        href={`/rfps/${rfpId}/drafting?requirement=${encodeURIComponent(id)}`}
      >
        {words} {label}
      </TextLink>
    ) : (
      <span>Before the first answer</span>
    );
  };
  const parts = [
    `${count(extras.loose.length, "paragraph")} typed outside the answer boxes`,
  ];
  return (
    <Card
      id="also-in-file"
      title="Also in the file"
      meta={extras.loose.length}
      bodyClassName="flex flex-col gap-3 p-4"
    >
      <p className="text-table text-pretty text-muted-foreground">
        {parts.join(" and ")}. They do not change any answer; they are here so
        nothing written in Word is lost. Work what matters into its answer.
      </p>
      <ul className="flex flex-col gap-3">
        {extras.loose.map((l, i) => (
          <li
            key={`l${i}`}
            className="flex flex-col gap-1 border-l-2 border-border-strong pl-3 text-table"
          >
            <span className="text-meta text-tertiary">
              Typed outside the boxes · {answer(l.after, "after")}
            </span>
            <span className="font-reading text-pretty">{l.text}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** D-414. Word comments on the cover and the letter, as the file holds them: they are on no answer's thread. */
function LetterComments({ comments }: { comments: WordExtras["comments"] }) {
  return (
    <Card
      id="letter-comments"
      title="Comments on the cover and letter"
      meta={comments.length}
      bodyClassName="flex flex-col gap-3 p-4"
    >
      <ul className="flex flex-col gap-3">
        {comments.map((c, i) => (
          <li
            key={`c${i}`}
            className="flex flex-col gap-1 border-l-2 border-border-strong pl-3 text-table"
          >
            <span className="text-meta text-tertiary">
              {c.author}
              {c.date ? ` · ${formatDateTime(c.date)}` : ""}
              {c.words
                ? ` · on “${c.words.length > 80 ? `${c.words.slice(0, 80)}…` : c.words}”`
                : ""}
            </span>
            <span className="text-pretty">{c.text}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
