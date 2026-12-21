import { instantMs } from "@/lib/time/zone";
import { formatDateTime, formatDeadlineTime } from "@/components/rfp/dates";
import { dueWords } from "@/lib/review/due-choice";
import { Card } from "@/components/tsi/card";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { weekdayMonthDay } from "@/lib/format/date";
import type { Db } from "@/lib/domain/db";
import { expert_documents, rfp_opportunities } from "@/lib/domain/schema";
import { deskHeader, deskLapsed, type DeskEntry, type DeskRow } from "@/lib/review/expert-desk";
import { resolveReviewLink } from "@/lib/review/review-links";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { eq } from "drizzle-orm";
import { ReviewEntry } from "./entry-view";
import { DocumentAnswers } from "./document-answers";
import { FormAnswer } from "./form-answer";
import { documentByLink, documentPage, type DocPage } from "@/lib/review/expert-document-view";
import { pageSections, rfpSection, waiting, type DocRow, type RfpSection } from "@/lib/review/expert-page-view";
import { pageLapsed, type PageRow } from "@/lib/review/expert-page";
import { monthDay } from "@/lib/format/date";
import { Frame, Notice, firstName, isPast } from "./frame";
import { CardFileReply } from "@/components/review-link/expert-file-reply";
import { fileReading, fileScope } from "@/lib/review/expert-file-link";
import { sendFileAction } from "./actions";
import { askKind } from "@/lib/review/ask-kinds";

/**
 * D-212. An expert's one link for one RFP: every question and answer review routed to them on it,
 * with the way into each and back. `?entry=<id>` opens one on the usual page, with the way back to
 * this list and on to the next. It is the credential for exactly what is routed to this person on
 * this RFP and nothing else; each answer is recorded through that item's own request, as them.
 */
export function ExpertLinkPage({
  db,
  desk,
  token,
  entry,
  doc = null,
  locked = null,
  file = null,
}: {
  db: Db;
  desk: DeskRow;
  token: string;
  entry: string | null;
  /** D-270: a document sent whole, opened on its own page. */
  doc?: string | null;
  /** D-341: why this browser may not answer here. */
  locked?: string | null;
  /** D-337: the file the expert sent from this page. */
  file?: string | null;
}) {
  const requester = firstName(actorName(desk.created_by));
  if (desk.status === "revoked") {
    return (
      <Frame>
        <Notice title="This link was replaced.">
          Ask {requester} for the new one.
        </Notice>
      </Frame>
    );
  }
  if (deskLapsed(desk)) {
    return (
      <Frame>
        <Notice title="This link has expired.">
          It stopped working on {formatDateTime(desk.expires_at)}. Ask{" "}
          {requester} for a new one.
        </Notice>
      </Frame>
    );
  }
  if (doc) {
    const page = documentPage(db, desk, token, doc);
    if (page) return <DocumentView token={token} base={`/r/${token}`} page={page} locked={!!locked} />;
  }
  const rfp = db
    .select({ name: rfp_opportunities.rfp_name, due: rfp_opportunities.submission_deadline, zone: rfp_opportunities.submission_timezone })
    .from(rfp_opportunities)
    .where(eq(rfp_opportunities.rfp_id, desk.rfp_id))
    .get();
  const section = rfpSection(db, desk, token, { name: rfp?.name ?? "this RFP", due: rfp?.due ?? null, zone: rfp?.zone ?? null });
  const picked = entry ? section.entries.find((e) => e.path.endsWith(`?entry=${entry}`)) : undefined;
  if (picked) {
    const link = resolveReviewLink(db, picked.token);
    if (link.state !== "unknown")
      return (
        <ReviewEntry
          db={db}
          token={picked.token}
          link={link}
          nav={{ packet: token, entries: section.entries, index: picked.index, expert: true }}
          locked={locked}
          file={file}
        />
      );
  }
  return <ExpertList db={db} desk={desk} token={token} section={section} requester={requester} file={file} locked={!!locked} />;
}

/** D-270: a document sent whole, on its own page, with the way back to everything on the link. */
function DocumentView({ token, base, page, locked, preview = false }: { token: string; base: string; page: DocPage; locked: boolean; preview?: boolean }) {
  const closed = page.document.closed_at ? { by: actorName(page.document.closed_by), on: monthDay(page.document.closed_at) } : null;
  // D-412: a form to fill in has its own page: its pages to download, and the completed copy to upload.
  if (askKind(page.document.ask_kind).form && page.confirm)
    return (
      <Frame kind="Form to fill in">
        <a href={base} className={cn(LINK_ALONE, "w-fit text-meta")}>
          ‹ Everything on {preview ? "the page" : "your link"}
        </a>
        <FormAnswer
          locked={locked || preview}
          token={token}
          documentId={page.document.expert_document_id}
          title={page.document.title}
          sender={page.sender.name.split(" ")[0]}
          due={page.due_at ? `by ${dueWords(page.due_at)}` : null}
          form={page.form}
          item={page.confirm}
          files={page.files}
          closed={closed}
        />
      </Frame>
    );
  return (
    <Frame kind="Document review">
      <a href={base} className={cn(LINK_ALONE, "w-fit text-meta")}>
        ‹ Everything on {preview ? "the page" : "your link"}
      </a>
      <DocumentAnswers
        locked={locked}
        token={token}
        documentId={page.document.expert_document_id}
        title={page.document.title}
        rfpName={page.rfp_name}
        personName={page.person_name}
        sender={page.sender}
        due={page.due_at ? `by ${dueWords(page.due_at)}` : null}
        sections={page.sections}
        confirm={page.confirm}
        files={page.files}
        answered={page.answered}
        total={page.total}
        file={page.file && !preview}
        closed={closed}
        finished={!!page.document.finished_at}
      />
    </Frame>
  );
}

function stateOf(e: DeskEntry): string {
  if (e.closed) return `No longer needed. Approved by ${e.closed.by} on ${monthDay(e.closed.at)}.`;
  if (e.link.state === "completed") return "Done";
  if (e.link.state === "expired") return "Expired";
  if (e.link.state === "closed") return "Closed";
  if (e.link.state !== "unknown" && e.link.superseded) return "Changed since";
  return e.due_at
    ? `${isPast(e.due_at) ? "Was due" : "Due"} ${weekdayMonthDay(e.due_at)}`
    : "Waiting";
}

function EntryRow({ e, rfp }: { e: DeskEntry; rfp?: string }) {
  return (
    <li className="flex flex-col gap-1 px-4 py-3 text-body sm:flex-row sm:items-center sm:gap-3">
      <span className="min-w-0 flex-1">
        {e.closed ? (
          // Closed by the writer: nothing to open, and anything the expert typed stays on TSI's record.
          <span className="line-clamp-2 text-muted-foreground">{e.title}</span>
        ) : (
          <a href={e.path} className={cn(LINK_ALONE, "line-clamp-2")}>
            {e.title}
          </a>
        )}
        <span className="block text-meta text-muted-foreground">
          {[e.kind === "answer" ? "Answer to check" : null, rfp].filter(Boolean).join(" · ")}
        </span>
      </span>
      <span
        className={cn(
          "shrink-0 text-meta sm:text-body",
          waiting(e) ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {stateOf(e)}
      </span>
    </li>
  );
}

function DocRowView({ row: { doc: d, answered, total, open }, base }: { row: DocRow; base: string }) {
  return (
    <li className="flex flex-col gap-1 px-4 py-3 text-body sm:flex-row sm:items-center sm:gap-3">
      <span className="min-w-0 flex-1">
        <a href={`${base}?doc=${d.expert_document_id}`} className={cn(LINK_ALONE, "line-clamp-2")}>
          {d.title}
        </a>
        <span className="block text-meta text-muted-foreground">{askKind(d.ask_kind).linkLine}</span>
      </span>
      <span className={cn("shrink-0 text-meta tabular-nums sm:text-body", open ? "text-foreground" : "text-muted-foreground")}>
        {d.closed_at ? "Closed" : askKind(d.ask_kind).onLink({ answered, total })}
      </span>
    </li>
  );
}

function ExpertList({
  db,
  desk,
  token,
  section,
  requester,
  file,
  locked,
}: {
  db: Db;
  desk: DeskRow;
  token: string;
  section: RfpSection;
  requester: string;
  file: string | null;
  locked: boolean;
}) {
  const name = deskHeader(db, desk) ?? "the named reviewer";
  const { docs: docRows, todo, done: rest, things } = section;
  const docTodo = docRows.filter((d) => d.open);
  return (
    <Frame>
      <header className="flex flex-col gap-1.5">
        <h1 className="text-title font-semibold text-pretty">
          {things
            ? `${requester} at TSI has ${things === 1 ? "1 thing" : `${things} things`} for you`
            : `Your link from ${requester} at TSI`}
        </h1>
        <p className="text-body text-muted-foreground">
          For {firstName(name)} · {section.name}
          {section.due
            ? ` · RFP due ${formatDeadlineTime(section.due, section.zone)}`
            : ""}
        </p>
        <p className="text-meta text-pretty text-tertiary">
          Open each one and reply in your own words. No account is needed. Only{" "}
          {requester} sees your replies, and nothing here reaches the buyer. New
          ones appear here as they come, so keep this link.
        </p>
      </header>
      {docRows.length > 0 && (
        <Card id="docs-h" title="Documents to review" meta={docRows.length}>
          <ol className="flex flex-col divide-y divide-divider">
            {docRows.map((d) => <DocRowView key={d.doc.expert_document_id} row={d} base={`/r/${token}`} />)}
          </ol>
        </Card>
      )}
      {todo.length > 0 ? (
        <Card id="todo-h" title="Waiting for you" meta={todo.length}>
          <ol className="flex flex-col divide-y divide-divider">
            {todo.map((e) => <EntryRow key={e.token} e={e} />)}
          </ol>
          {!locked && <CardFile db={db} token={token} rfp_id={null} file={file} />}
        </Card>
      ) : docTodo.length ? null : (
        <Notice level={2} title="Nothing is waiting for you.">
          {requester} will add anything new here.
        </Notice>
      )}
      {rest.length > 0 && (
        <Card id="rest-h" title="Done or closed" meta={rest.length}>
          <ol className="flex flex-col divide-y divide-divider">
            {rest.map((e) => <EntryRow key={e.token} e={e} />)}
          </ol>
        </Card>
      )}
    </Frame>
  );
}

/**
 * D-273. An expert's one link across RFPs: a card per RFP with something waiting, soonest due first,
 * and what they finished in the last 30 days under them. `?entry=<id>` and `?doc=<id>` open one item
 * as on an RFP's link, with the way back to this page and on to the next on the same RFP.
 */
export function ExpertPageLink({ db, page, token, entry, doc = null, locked = null, file = null, rfp = null }: { db: Db; page: PageRow; token: string; entry: string | null; doc?: string | null; locked?: string | null; file?: string | null; rfp?: string | null }) {
  const requester = firstName(actorName(page.created_by));
  if (page.status === "revoked") {
    return (
      <Frame kind="Expert link">
        <Notice title="This link stopped working.">Ask {requester} at TSI for a new one.</Notice>
      </Frame>
    );
  }
  if (pageLapsed(page)) {
    return (
      <Frame kind="Expert link">
        <Notice title="This link has expired.">
          It stopped working on {formatDateTime(page.expires_at)}. Ask {requester} at TSI for a new one.
        </Notice>
      </Frame>
    );
  }
  if (doc) {
    const found = documentByLink(db, token, doc);
    const view = "message" in found ? null : documentPage(db, found.desk, token, doc);
    if (view) return <DocumentView token={token} base={`/r/${token}`} page={view} locked={!!locked} />;
  }
  const sections = pageSections(db, page, token);
  return <ExpertPageList db={db} person_id={page.person_id} token={token} base={`/r/${token}`} sections={sections} entry={entry} worksUntil={page.expires_at} locked={locked} file={file} rfp={rfp} />;
}

/**
 * D-341. The same page, read inside Signet by a writer or super admin with no link: every item shows its
 * own state and nothing can be answered. It works for every expert, whether their link opens or not.
 */
export function ExpertPagePreview({ db, person_id, base, entry, doc, locked, hidden }: { db: Db; person_id: string; base: string; entry: string | null; doc: string | null; locked: string; hidden: (rfp_id: string) => boolean }) {
  if (doc) {
    const found = db.select().from(expert_documents).where(eq(expert_documents.expert_document_id, doc)).get();
    const view = found && found.person_id === person_id && !hidden(found.rfp_id) ? documentPage(db, { rfp_id: found.rfp_id, person_id }, "", doc) : null;
    if (view) return <DocumentView token="" base={base} page={view} locked preview />;
  }
  const sections = pageSections(db, { person_id }, "", new Date(), { base }).filter((s) => !hidden(s.rfp_id));
  return <ExpertPageList db={db} person_id={person_id} token="" base={base} sections={sections} entry={entry} worksUntil={null} locked={locked} preview />;
}

function ExpertPageList({
  db,
  person_id,
  token,
  base,
  sections,
  entry,
  worksUntil,
  locked,
  file = null,
  rfp = null,
  preview = false,
}: {
  db: Db;
  person_id: string;
  token: string;
  base: string;
  sections: RfpSection[];
  entry: string | null;
  worksUntil: string | null;
  locked: string | null;
  file?: string | null;
  rfp?: string | null;
  preview?: boolean;
}) {
  if (entry) {
    // The way on from an item runs through every RFP on the link, in the order the page lists them.
    const all = sections.flatMap((s) => s.entries).map((e, i) => ({ ...e, index: i + 1 }));
    const picked = all.find((e) => e.path.endsWith(`?entry=${entry}`));
    const link = picked ? (preview ? picked.link : resolveReviewLink(db, picked.token)) : null;
    if (picked && link && link.state !== "unknown")
      return <ReviewEntry db={db} token={picked.token} link={link} nav={{ packet: token, entries: all, index: picked.index, expert: true, home: base }} locked={locked} file={file} />;
  }
  const name = deskHeader(db, { person_id }) ?? "you";
  const waitingOn = sections.filter((s) => s.things);
  const things = waitingOn.reduce((n, s) => n + s.things, 0);
  const done = sections.flatMap((s) => [
    ...s.docs.filter((d) => !d.open).map((d) => ({ kind: "doc" as const, d, rfp: s.name })),
    ...s.done.map((e) => ({ kind: "entry" as const, e, rfp: s.name })),
  ]);
  return (
    <Frame kind="Expert link">
      <header className="flex flex-col gap-1.5">
        <h1 className="text-title font-semibold text-pretty">
          {things ? `TSI has ${things === 1 ? "1 thing" : `${things} things`} for you` : "Nothing is waiting for you"}
        </h1>
        <p className="text-body text-muted-foreground">
          For {firstName(name)}
          {waitingOn.length > 1 ? ` · ${waitingOn.length} RFPs` : ""}
          {worksUntil ? ` · works until ${weekdayMonthDay(worksUntil)}` : ""}
        </p>
        <p className="text-meta text-pretty text-tertiary">
          Everything TSI asks you, on any RFP, comes to this one link, so keep it. Open each item and reply in your own
          words. No account is needed. Only TSI sees your replies, and nothing here reaches the buyer. Each time TSI sends you
          more, the end date moves later.
        </p>
      </header>
      {waitingOn.map((s) => (
        <Card
          key={s.rfp_id}
          id={`rfp-${s.rfp_id}`}
          title={s.name}
          meta={s.due && instantMs(s.due, s.zone) > new Date().getTime() ? `RFP due ${formatDeadlineTime(s.due, s.zone)}` : undefined}
        >
          <ol className="flex flex-col divide-y divide-divider">
            {s.docs.filter((d) => d.open).map((d) => <DocRowView key={d.doc.expert_document_id} row={d} base={base} />)}
            {s.todo.map((e) => <EntryRow key={e.token} e={e} />)}
          </ol>
          {!locked && <CardFile db={db} token={token} rfp_id={s.rfp_id} file={rfp === s.rfp_id ? file : null} />}
        </Card>
      ))}
      {!waitingOn.length && (
        <Notice level={2} title="Nothing is waiting for you.">
          {preview && !done.length ? `Nothing has been sent to ${firstName(name)} yet.` : "Anything TSI sends you next shows here."}
        </Notice>
      )}
      {done.length > 0 && (
        <Card id="done-h" title="Done in the last 30 days" meta={done.length}>
          <ol className="flex flex-col divide-y divide-divider">
            {done.map((x) =>
              x.kind === "doc" ? <DocRowView key={x.d.doc.expert_document_id} row={x.d} base={base} /> : <EntryRow key={x.e.token} e={x.e} rfp={x.rfp} />,
            )}
          </ol>
        </Card>
      )}
    </Frame>
  );
}

/**
 * D-337. "Answer these with files" under an RFP card's questions, when two or more of them can
 * take a file (open, not a gate, RFP not moot). One question opens on its own page, with the file beside its reply box.
 */
function CardFile({ db, token, rfp_id, file }: { db: Db; token: string; rfp_id: string | null; file: string | null }) {
  const scope = fileScope(db, token, rfp_id);
  if ("ok" in scope || scope.questions.length < 2) return null;
  const reading = file ? fileReading(db, scope, file.split(",")) : null;
  return <CardFileReply reading={reading} upload={`/r/${encodeURIComponent(token)}/upload${rfp_id ? `?rfp=${encodeURIComponent(rfp_id)}` : ""}`} send={sendFileAction.bind(null, token, rfp_id)} rfp_id={rfp_id} />;
}
