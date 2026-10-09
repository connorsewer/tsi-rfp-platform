import Link from "next/link";
import { notFound } from "next/navigation";
import { ChangesReview } from "@/components/export/changes-review";
import { formatDateTime } from "@/components/rfp/dates";
import { SectionHeading } from "@/components/tsi/page-header";
import { getDb } from "@/lib/domain/db";
import { changesView } from "@/lib/export/changes-view";
import { decideRfpChange, placeChangeAction, placeFactAction } from "../../../drafting/actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import fs from "node:fs";
import path from "node:path";
import { eq, inArray } from "drizzle-orm";
import { requirements, rfp_opportunities } from "@/lib/domain/schema";
import { appWords, readWordExtras, type WordExtras } from "@/lib/export/word-extras";
import { count } from "@/lib/format/count";

export const metadata = { title: "Changes from Word · TSI RFX" };
export const dynamic = "force-dynamic";

/** The changes an edited working copy proposes for this RFP's answers, each accepted or rejected on its own. */
export default async function RfpChangesPage({ params }: PageProps<"/rfps/[rfp_id]/export/changes/[import_id]">) {
  await showViewerTimes();
  const { rfp_id, import_id } = await params;
  const db = getDb();
  const view = changesView(db, import_id);
  if (!view || view.import.rfp_id !== rfp_id) notFound();
  const extras = await alsoInFile(view.import.file_path, rfp_id);
  return (
    <div className="flex max-w-[76ch] flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        {/* The RFP header owns the page's h1 (audit IX-33); this is the stage's section title. */}
        <SectionHeading title={<>Changes from {view.import.file_name}</>} />
        <p className="text-table text-muted-foreground">
          Uploaded by {view.import.uploaded_by_name} {formatDateTime(view.import.uploaded_at)} · {view.import.summary.found} {view.import.summary.found === 1 ? "answer" : "answers"} in the file, {view.import.summary.unchanged} unchanged ·{" "}
          <Link href={`/rfps/${rfp_id}/export#s-word`} className="text-link underline decoration-link/40 underline-offset-2 hover:decoration-link outline-none focus-visible:focus-ring rounded-xs">
            Back to Export
          </Link>
        </p>
      </div>
      {extras && <AlsoInFile rfpId={rfp_id} extras={extras} />}
      <ChangesReview rows={view.rows} decide={decideRfpChange.bind(null, rfp_id)} place={placeChangeAction.bind(null, rfp_id)} placeFact={placeFactAction.bind(null, rfp_id)} />
    </div>
  );
}

/** Writer view W3: the file's Word comments and its words outside the answer boxes, read from the file as uploaded. */
async function alsoInFile(file_path: string, rfp_id: string): Promise<(WordExtras & { labels: Map<string, string> }) | null> {
  const db = getDb();
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const file = path.join(process.cwd(), file_path);
  if (!rfp || !fs.existsSync(file)) return null;
  const extras = await readWordExtras(fs.readFileSync(file), appWords(db, rfp)).catch(() => null);
  if (!extras || (!extras.comments.length && !extras.loose.length)) return null;
  const ids = [...extras.comments.map((c) => c.on), ...extras.loose.map((l) => l.after)].filter((x): x is string => !!x);
  const rows = ids.length ? db.select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(inArray(requirements.requirement_id, ids)).all() : [];
  return { ...extras, labels: new Map(rows.map((r) => [r.id, r.label ?? `#${r.ordinal + 1}`])) };
}

/** Nothing a person wrote in Word is dropped: their comments and loose paragraphs, by the answer they sit at, to work in or leave. */
function AlsoInFile({ rfpId, extras }: { rfpId: string; extras: WordExtras & { labels: Map<string, string> } }) {
  const at = (id: string | null) => (id ? extras.labels.get(id) : undefined);
  const answer = (id: string | null, words: string) => {
    const label = at(id);
    return label && id ? (
      <Link href={`/rfps/${rfpId}/drafting?requirement=${encodeURIComponent(id)}`} className="text-link underline decoration-link/40 underline-offset-2 hover:decoration-link outline-none focus-visible:focus-ring rounded-xs">
        {words} {label}
      </Link>
    ) : (
      <span>Before the first answer</span>
    );
  };
  const parts = [extras.comments.length ? count(extras.comments.length, "Word comment") : null, extras.loose.length ? `${count(extras.loose.length, "paragraph")} typed outside the answer boxes` : null].filter(Boolean);
  return (
    <section aria-labelledby="also-in-file" className="flex flex-col gap-3 rounded-md border border-border bg-surface p-4">
      <div className="flex flex-col gap-0.5">
        <h2 id="also-in-file" className="text-table font-semibold">
          Also in the file
        </h2>
        <p className="text-table text-pretty text-muted-foreground">{parts.join(" and ")}. They don&rsquo;t change any answer; they&rsquo;re here so nothing written in Word is lost. Work what matters into its answer.</p>
      </div>
      <ul className="flex flex-col gap-3">
        {extras.comments.map((c, i) => (
          <li key={`c${i}`} className="flex flex-col gap-1 border-l-2 border-activity pl-3 text-table">
            <span className="text-meta text-tertiary">
              {c.author} commented · {answer(c.on, "on")}
            </span>
            <span className="text-pretty whitespace-pre-line">{c.text}</span>
          </li>
        ))}
        {extras.loose.map((l, i) => (
          <li key={`l${i}`} className="flex flex-col gap-1 border-l-2 border-border-strong pl-3 text-table">
            <span className="text-meta text-tertiary">Typed outside the boxes · {answer(l.after, "after")}</span>
            <span className="font-reading text-pretty">{l.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
