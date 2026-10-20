import { ArrowRight, Download, ExternalLink } from "lucide-react";
import { restrictedOf, restrictedWords } from "@/lib/library/restricted";
import { Fragment } from "react";
import { buttonVariants } from "@/components/ui/button";
import Link from "next/link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { rfpShortName } from "@/components/rfp/short-name";
import { label } from "@/components/rfp/labels";
import { TextLink } from "@/components/tsi/text-link";
import { RichBlocks, RichInline, type Leaf } from "@/components/tsi/rich-text";
import { markSearch } from "@/components/tsi/search-marks";
import { searchPattern, searchWords, splitMarks } from "@/lib/text/search-words";
import { plainText } from "@/lib/text/rich";
import type { ContentDetail, LedgerRow, RefineNotes, SourceRow, UsageRow } from "@/lib/library/detail";
import { withTables } from "@/lib/library/answer-tables";
import { splitFillIns } from "@/lib/library/copy-answer";
import { actorName } from "@/lib/shell/people";
import { expertHold, type ExpertVerdict } from "@/lib/library/expert-verdicts";
import { VERDICT_WORDS } from "@/lib/library/expert-verdict-words";
import { countGrouped } from "@/lib/format/count";
import { cadenceWords, isEntryCadence } from "@/lib/library/review-cadence";
import { fmt, originLabel, reviewTeams, shelfLabel, shortDate } from "../labels";
import { shownZone } from "@/lib/time/request-zone";
import { Tip } from "@/components/tsi/tip";

type Item = ContentDetail["item"];

import { TrustChip } from "../trust-chip";
import { CleanupFlags } from "../cleanup-flags";
import type { CleanupLine } from "@/lib/library/cleanup-record";
import { QUALITY_WORDS } from "@/lib/library/cleanup-reason";
import type { CleanupFlag } from "@/lib/library/cleanup";
import { cn } from "@/lib/utils";
import { APPROVED_TRUST } from "@/lib/domain/trust-sets";
import { plainDetail } from "@/components/tsi/governance-map";
import { ReqLabel } from "@/components/tsi/req-label";
import { usedOf, usedWords, type Used } from "@/lib/library/used-count";
import { sourceTags, type EntryDates } from "@/lib/library/entry-dates";

export { TrustChip };

function dateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: shownZone() });
}

const APPROVED = new Set<string>(APPROVED_TRUST);

/**
 * What the old "Can I use it?" cell said that the trust chip doesn't: the conditions, and
 * the limits of the statuses whose name alone doesn't say how drafting treats them.
 */
function usageLimit(status: string, conditions: string | null): string | null {
  switch (status) {
    case "approved_with_conditions":
      return conditions ? `Use only if: ${conditions}` : "Use with the conditions in the latest review.";
    case "reference_only":
      return "For background only. Drafting doesn't put it in answers.";
    case "opportunity_specific":
      return "Only for the RFP it was written for.";
    case "stale":
      return "Needs a fresh review before it goes in an answer.";
    default:
      return null;
  }
}

interface DocumentMeta {
  shelf?: string;
  doc_type_label?: string;
  entity?: string;
  valid_through?: string | null;
  dated?: string | null;
  year?: number | null;
  person?: string | null;
  superseded_by?: string | null;
  looks_old?: boolean;
  text_status?: string;
  text_note?: string | null;
  page_count?: number | null;
  file?: { name: string; size_bytes: number; relative_path: string; mime: string };
  /** D-097: added in the app rather than from the SharePoint folder. */
  uploaded?: { by: string; at: string };
  /** D-213: the fields a person corrected on the page. */
  set_in_app?: { valid_through?: unknown };
}

const dayMonthYear = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1_048_576) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

/**
 * A document on a library shelf, from the SharePoint folder or added in the app: what it is,
 * whose, good until when, and the file. `replace` is the page's Replace file act (D-097).
 */
function DocumentCard({ item, now = new Date(), replace, correct }: { item: Item; now?: Date; replace?: React.ReactNode; correct?: React.ReactNode }) {
  const m = (item.metadata ?? {}) as DocumentMeta;
  if (!m.file) return null;
  const expired = !!m.valid_through && m.valid_through < now.toISOString().slice(0, 10);
  const href = `/content/${item.content_item_id}/file`;
  // Size and pages, whichever are known; no row when neither is.
  const fileLine = [Number.isFinite(m.file.size_bytes) && m.file.size_bytes >= 0 ? fileSize(m.file.size_bytes) : null, m.page_count ? countGrouped(m.page_count, "page") : null].filter(Boolean).join(", ");
  const facts: Array<[string, React.ReactNode]> = [
    ["Document", m.doc_type_label ?? "Document"],
    ["For", m.entity ?? "TSI"],
    ...(m.person ? ([["Person", m.person]] as Array<[string, React.ReactNode]>) : []),
    [
      "Valid through",
      m.valid_through ? (
        <span className={expired ? "font-semibold text-destructive" : undefined}>
          {dayMonthYear(m.valid_through)}
          {expired ? " (expired)" : ""}
        </span>
      ) : m.set_in_app?.valid_through ? (
        "No expiry"
      ) : m.year || m.dated ? (
        `Dated ${m.dated ? dayMonthYear(m.dated) : m.year}; no expiry ${m.uploaded ? "given" : "in the filename"}`
      ) : (
        <span className="text-tertiary">{m.uploaded ? "No expiry given" : "No date in the filename"}</span>
      ),
    ],
    ["Shelf", shelfLabel(m.shelf ?? "documents")],
    m.uploaded
      ? ["Added", `${actorName(m.uploaded.by)}, ${dayMonthYear(m.uploaded.at)}`]
      : ["Folder path", <span key="p" className="font-mono text-meta">{m.file.relative_path}</span>],
    ...(fileLine ? ([["File", fileLine]] as Array<[string, React.ReactNode]>) : []),
  ];
  // The rows the "Correct details" form edits: hidden while it is open, so each field shows once.
  const EDITED = new Set(["For", "Person", "Valid through"]);
  return (
    <section aria-labelledby="doc-h" className="mb-5 border-b border-divider pb-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 id="doc-h" className="min-w-0 text-table font-semibold break-words">
          {m.file.name}
        </h2>
        <div className="flex gap-2">
          <a href={href} target="_blank" rel="noopener" className={buttonVariants({ variant: "outline", size: "sm" })}>
            <ExternalLink aria-hidden className="size-3.5" />
            Open file
          </a>
          <a href={`${href}?download`} className={buttonVariants({ variant: "ghost", size: "sm" })}>
            <Download aria-hidden className="size-3.5" />
            Download
          </a>
          {!m.superseded_by && replace}
        </div>
      </div>
      <dl className="mt-3 grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-table has-data-editing:[&_[data-edited]]:hidden">
        {facts.map(([k, v]) => (
          <Fact key={k} k={k} edited={!!correct && EDITED.has(k)}>
            {v}
          </Fact>
        ))}
        {correct && (
          <>
            <dt className="sr-only">Correct details</dt>
            <dd className="col-span-2 mt-1 flex flex-col">{correct}</dd>
          </>
        )}
      </dl>
      {(m.superseded_by || m.looks_old || m.text_note) && (
        <ul className="mt-3 flex flex-col gap-1 border-t border-border pt-3 text-table text-muted-foreground">
          {m.superseded_by && (
            <li>
              A newer version is on file.{" "}
              <Link href={`/content/${m.superseded_by}`} className="text-foreground underline underline-offset-2 focus-visible:focus-ring">
                Open the current version
              </Link>
            </li>
          )}
          {m.looks_old && !m.superseded_by && <li>Dated two or more years ago. Nikki&apos;s cleanup rule archives 2024 and older.</li>}
          {m.text_note && <li>{m.text_note}</li>}
        </ul>
      )}
    </section>
  );
}

/** `search` is the Library search the entry was opened from: its words are marked in the answer (Nikki, 20 Oct). */
export function ContentPanel({ item, replace, correct, search }: { item: Item; replace?: React.ReactNode; correct?: React.ReactNode; search?: string | null }) {
  const body = item.content_text_or_reference;
  const pattern = searchPattern(searchWords(search));
  const images: Leaf = (t, key) => <Fragment key={key}>{withImages(t, item).map((part, i) => (typeof part === "string" ? <Fragment key={i}>{markFillIns(part, pattern)}</Fragment> : part))}</Fragment>;
  return (
    <div className="reading">
      <DocumentCard item={item} replace={replace} correct={correct} />
      {item.origin === "document_library" && body.trim() && <h2 className="mb-2 text-meta font-semibold text-muted-foreground">Text from the file</h2>}
      {/* The words the page shows, so a match inside a picture's id doesn't count. */}
      {pattern && splitMarks(plainText(body), pattern).length > 1 && (
        <p className="mb-3 flex items-center gap-2 font-sans text-meta text-muted-foreground">
          <span aria-hidden className="h-3 w-4 shrink-0 rounded-[2px] bg-selection shadow-[inset_0_-1px_0_var(--activity)]" />
          Marked: the words you searched for. <TextLink href={`/content/${item.content_item_id}`}>Clear marks</TextLink>
        </p>
      )}
      {/* D-060: bold, italic and lists read as formatting; tables and pictures as before. */}
      <RichBlocks
        text={body}
        leaf={images}
        paragraph={(p, i) =>
          withTables(p.trim()).map((part, j) =>
            typeof part === "string" ? (
              <p key={`${i}.${j}`} className="mb-4 whitespace-pre-wrap last:mb-0">
                <RichInline text={part} leaf={images} />
              </p>
            ) : (
              // A table in the answer is the shared table, its first row the header.
              <Table key={`${i}.${j}`} frameClassName="mb-4 last:mb-0" className="text-body">
                <TableHeader>
                  <TableRow>
                    {part[0].map((cell, c) => (
                      <TableHead key={c} className="h-auto py-1.5 align-top text-body font-semibold whitespace-pre-wrap text-foreground">
                        <RichInline text={cell} leaf={images} />
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {part.slice(1).map((row, r) => (
                    <TableRow key={r}>
                      {row.map((cell, c) => (
                        <TableCell key={c} top className="whitespace-pre-wrap">
                          <RichInline text={cell} leaf={images} />
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ),
          )
        }
      />
    </div>
  );
}

/** Merge fields and blanks read as places to fill in. */
function markFillIns(text: string, search: RegExp | null = null) {
  return splitFillIns(text).map((p, i) =>
    typeof p === "string" ? (
      <Fragment key={i}>{markSearch(p, search, String(i))}</Fragment>
    ) : (
      <Tip key={i} plain text={"Fill this in before the answer goes out"}><mark className="rounded-xs bg-surface-subtle px-0.5 text-inherit underline decoration-dashed underline-offset-2">
        {p.fill}
      </mark></Tip>
    ),
  );
}

/** D-045: `[image N]` in an imported answer shows the picture the export carried, when there is one. */
function withImages(text: string, item: Item): React.ReactNode[] {
  const images = (item.metadata as { images?: ({ mime?: string } | null)[] }).images;
  if (!images?.length) return [text];
  return text.split(/(\[image \d{1,4}\])/).map((part, i) => {
    const n = /^\[image (\d{1,4})\]$/.exec(part)?.[1];
    const img = n ? images[Number(n) - 1] : null;
    if (!n || !img || !/^image\/(png|jpeg|gif|bmp)$/.test(img.mime ?? "")) return part;
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a stored file behind the site password, not a static asset
      <img key={i} src={`/content/${item.content_item_id}/image/${n}`} alt={`Image ${n} from the Responsive answer`} loading="lazy" className="my-2 block h-auto max-w-full rounded-sm border border-border" />
    );
  });
}

/** Rendered only when there are sources; the page says "no sources" in its one empty line. */
/** Who recorded the citation, in words: a draft or an accepted change writes these, not a person (names in UI, never ids). */
const CAPTURED_BY: Record<string, string> = { "draft.draftResponse": "A draft", "changes.decideProposed": "An accepted change" };
const capturedBy = (id: string) => CAPTURED_BY[id] ?? actorName(id);

export function EvidenceList({ sources }: { sources: SourceRow[] }) {
  return (
    <ul className="divide-y divide-divider">
      {sources.map((s) => (
        <li key={s.source_reference_id}>
          <Link href={`?ev=ref:${s.source_reference_id}`} scroll={false} className="block px-4 py-2.5 hover:bg-surface-hover outline-none focus-visible:focus-ring focus-visible:-outline-offset-2">
            <div className="flex items-center gap-2 text-table">
              <span className="text-foreground">{label(s.locator_type)}</span>
              <span className="font-mono text-meta text-muted-foreground">{s.locator_value}</span>
              <span className="ml-auto text-meta text-tertiary">
                {capturedBy(s.captured_by)} · {shortDate(s.captured_at)}
              </span>
            </div>
            {s.evidence_text && <p className="mt-1 line-clamp-3 text-table text-muted-foreground">{s.evidence_text}</p>}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * The drafts that looked at the entry, cited or not. Used (D-256: Responsive's count plus each
 * bid sent since) is said once, in the side column.
 */
export function UsagePanel({ usage }: { usage: UsageRow[] }) {
  return (
    <Table fixed aria-label="RFPs that drew on this entry">
      <TableHeader>
        <TableRow>
          <TableHead className="w-auto">RFP</TableHead>
          <TableHead hide="xl" className="w-[34%]">
            Requirement
          </TableHead>
          <TableHead hide="2xl" className="w-[130px]">
            Cited
          </TableHead>
          <TableHead hide="3xl" className="w-[96px]">
            Edited after
          </TableHead>
          <TableHead className="w-[92px]">Date</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {usage.map((u) => (
          <TableRow key={u.retrieval_snapshot_id}>
            <TableCell className="truncate">
              <TextLink href={`/rfps/${u.rfp_id}/drafting`}>
                {u.rfp ? rfpShortName(u.rfp) : "Unknown RFP"}
              </TextLink>
            </TableCell>
            <TableCell hide="xl" className="truncate" title={u.requirement_text ?? undefined}>
              {u.requirement_label && <ReqLabel className="mr-1.5 text-meta">{u.requirement_label}</ReqLabel>}
              <span className="text-muted-foreground">{u.requirement_text ?? ""}</span>
            </TableCell>
            <TableCell hide="2xl" className="truncate">
              {u.cited ? "Cited" : "Seen, not cited"}
            </TableCell>
            <TableCell hide="3xl" className="truncate">
              {u.edited === null ? <span className="text-tertiary">No answer</span> : u.edited ? "Yes" : "No"}
            </TableCell>
            <TableCell className="truncate tabular-nums">{shortDate(u.at)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** D-071: what the expert said, in one sentence, with their reason or conditions. */
function verdictLine(v: ExpertVerdict): string {
  const end = (t: string) => (/[.!?”"]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`);
  const detail = v.action === "approve_with_conditions" && v.conditions ? ` Conditions: ${end(v.conditions)}` : v.reason ? ` “${v.reason.trim()}”` : "";
  const domain = v.action === "ask_other_domain" && v.requested_domain ? ` (${label(v.requested_domain)})` : "";
  return `${v.reviewer} ${VERDICT_WORDS[v.action]}${domain}${v.version ? `, version ${v.version}` : ""}.${detail}`;
}

export function ReviewsPanel({ ledger, roster, verdicts = [] }: { ledger: LedgerRow[]; roster: Map<string, string>; verdicts?: ExpertVerdict[] }) {
  return (
    <div className="flex flex-col">
      {verdicts.length > 0 && (
        <section aria-labelledby="verdicts-h">
          <h2 id="verdicts-h" className="px-4 pt-3 pb-1 text-meta font-semibold text-muted-foreground">
            From review links
          </h2>
          <ol className="divide-y divide-divider">
            {verdicts.map((v) => (
              <li key={v.review_id} className="flex flex-wrap items-baseline gap-x-3 px-4 py-3 text-table">
                <span className="min-w-0 flex-1 whitespace-pre-wrap">{verdictLine(v)}</span>
                {!v.settled && <span className="text-meta text-muted-foreground">Waiting for the owner</span>}
                <time dateTime={v.at} className="text-meta text-tertiary tabular-nums">
                  {dateTime(v.at)}
                </time>
              </li>
            ))}
          </ol>
        </section>
      )}
      {ledger.length === 0 ? (
        <p className="px-4 py-3 text-table text-muted-foreground">No trust decisions yet. The owner records one, with the expert&apos;s verdict filled in.</p>
      ) : (
        <section aria-labelledby="ledger-h">
          {verdicts.length > 0 && (
            <h2 id="ledger-h" className="border-t border-divider px-4 pt-3 pb-1 text-meta font-semibold text-muted-foreground">
              Trust decisions
            </h2>
          )}
          <ol className="divide-y divide-divider">
            {ledger.map((l) => (
              <li key={l.ledger_id} className="px-4 py-3">
                <div className="flex flex-wrap items-center gap-2 text-table">
                  <TrustChip status={l.from_trust_status} />
                  <ArrowRight aria-label="to" className="size-3.5 text-tertiary" />
                  <TrustChip status={l.to_trust_status} by={actorName(l.actor_id, roster)} />
                  <time dateTime={l.at} className="ml-auto text-meta text-tertiary tabular-nums">
                    {dateTime(l.at)}
                  </time>
                </div>
                {l.note && <p className="mt-1.5 text-table whitespace-pre-wrap">{l.note}</p>}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

function Fact({ k, children, edited }: { k: string; children: React.ReactNode; edited?: boolean }) {
  return (
    <>
      <dt className="text-muted-foreground" data-edited={edited || undefined}>
        {k}
      </dt>
      <dd className="min-w-0 break-words" data-edited={edited || undefined}>
        {children}
      </dd>
    </>
  );
}

const missing = (text: string) => <span className="text-tertiary">{text}</span>;

/** Side column: owner and the governance metadata. Missing fields say what's missing. */
interface EnrichmentMeta {
  at: string;
  summary: string | null;
  issuer: string | null;
  topic_suggestion: { value: string; probability: number } | null;
  topics_added: string[];
  lob_suggestion: { value: string; probability: number } | null;
  doc_type_suggestion: { value: string; probability: number } | null;
  client_specific?: boolean;
  client_specific_probability?: number | null;
}

const pct = (p: number) => `${Math.round(p * 100)}%`;

/**
 * D-020 tagging pass: what the models read in the text. Topic and line of business suggestions
 * sit with the tags, and the one-client and out-of-date reads are Library cleanup flags.
 */
function EnrichmentFacts({ e }: { e?: EnrichmentMeta }) {
  if (!e?.summary && !e?.doc_type_suggestion && !e?.issuer) return null;
  return (
    <section aria-labelledby="ai-h">
      <h2 id="ai-h" className="mb-1.5 text-meta font-semibold text-muted-foreground">
        Read by the tagging pass, {shortDate(e.at)}
      </h2>
      <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
        {e?.summary && <Fact k="Summary">{e.summary}</Fact>}
        {e?.doc_type_suggestion && <Fact k="Document type">{`${label(e.doc_type_suggestion.value)} (${pct(e.doc_type_suggestion.probability)})`}</Fact>}
        {e?.issuer && <Fact k="Issuer">{e.issuer}</Fact>}
      </dl>
    </section>
  );
}


/**
 * D-027 refine pass: every cleanup flag on the entry, open or settled with who and when, and under
 * each open one what the pass found (the copy it folds into, the answer it disagrees with, the
 * figure to check). A settled flag shows no finding, so nothing red sits under a tick. What isn't a
 * flag on this entry (copies folded into it, the family it heads) follows the list.
 */
function RefineFacts({ id, r, unfold, lines = [] }: { id: string; r: RefineNotes | null; unfold?: React.ReactNode; lines?: CleanupLine[] }) {
  const link = (x: { id: string; title: string }) => (
    <Link href={`/content/${x.id}`} className="text-foreground underline underline-offset-2 focus-visible:focus-ring">
      {x.title.trim().replace(/[.?!:;]+$/, "")}
    </Link>
  );
  const open = new Set(lines.filter((l) => !l.settled).map((l) => l.flag));
  const found: Partial<Record<CleanupFlag, React.ReactNode>> = {};
  if (r?.duplicate_of && open.has("folded"))
    found.folded = (
      <>
        Says the same as {link(r.duplicate_of)}. Drafting uses that one. <TextLink href={`/content/${id}/compare/${r.duplicate_of.id}`}>Compare</TextLink> {unfold}
      </>
    );
  if (r?.conflicts.length && open.has("conflict"))
    found.conflict = r.conflicts.map((c) => (
      <span key={c.id} className="block">
        Gives different facts from {link(c)} for the same question ({pct(c.probability)}). <TextLink href={`/content/${id}/compare/${c.id}`}>Compare side by side</TextLink>
      </span>
    ));
  const quality = r?.quality.filter((q) => QUALITY_WORDS[q]) ?? [];
  if (quality.length && open.has("no_answer")) found.no_answer = quality.map((q) => QUALITY_WORDS[q]).join(" ");
  if (r?.facts.length && open.has("facts"))
    found.facts = r.facts.map((f, i) => (
      <span key={i} className="block">
        <span className="text-destructive">{f.verdict === "blocked" ? "May not be claimed" : f.verdict === "red" ? "Check this figure" : "Check this claim"}</span>: {plainDetail(f.detail)}
      </span>
    ));
  if (r?.family?.main && open.has("variant"))
    found.variant = (
      <>
        Answers the same question as {link(r.family.main)}, the main answer of {r.family.size}. Review it against that one. <TextLink href={`/content/${id}/compare/${r.family.main.id}`}>Compare</TextLink>
      </>
    );
  if (open.has("out_of_date")) found.out_of_date = "Check its dates and figures, then review it.";
  const heads = r?.family && !r.family.main ? r.family : null;
  const variants = r?.variants ?? [];
  // No heading over nothing, e.g. a quality mark the page has no words for.
  if (!lines.length && !heads && !variants.length) return null;
  return (
    <section aria-labelledby="refine-h">
      <h2 id="refine-h" className="mb-1.5 text-meta font-semibold text-muted-foreground">
        Library cleanup
      </h2>
      <CleanupFlags lines={lines} found={found} />
      {(heads || variants.length > 0) && (
        <ul className={cn("flex flex-col gap-1.5", lines.length > 0 && "mt-3 border-t border-border pt-3")}>
          {variants.length > 0 && (
            <li>
              {countGrouped(variants.length, "other entry", "other entries")} {variants.length === 1 ? "says" : "say"} the same thing and {variants.length === 1 ? "is" : "are"} folded into this one, so {variants.length === 1 ? "its" : "their"} wording finds it too:{" "}
              {variants.slice(0, 5).map((v, i) => (
                <span key={v.id}>
                  {i > 0 && "; "}
                  {link(v)}
                </span>
              ))}
              {variants.length > 5 && ` and ${variants.length - 5} more`}.
            </li>
          )}
          {heads && (
            <li>
              The main answer of {heads.size} that answer this question. Review it first; the others are versions of it
              {heads.others.length > 0 && (
                <>
                  :{" "}
                  {heads.others.map((v, i) => (
                    <span key={v.id}>
                      {i > 0 && "; "}
                      {link(v)}
                    </span>
                  ))}
                  {heads.size - 1 > heads.others.length && ` and ${heads.size - 1 - heads.others.length} more`}
                </>
              )}
              .
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

/** Metadata the page shows elsewhere, or that is bookkeeping for a pass rather than a fact about the entry. */
const HIDDEN = new Set([
  "enrichment",
  "stale_read",
  "edited_in_app",
  "refine",
  "refine_judged",
  "refine_keep_separate",
  "refine_before_edit",
  "family",
  "family_judged",
  "facts_check",
  "images",
  "set_in_app",
  "heavy_use",
  "not_in_export",
  "image_dependent",
  "replaced_by",
  "superseded_by",
  "labels",
  "retitled",
  "alternate_questions",
  "export_file",
  "older_reference",
  "blanks",
  "alert",
]);

const FIELD_NAMES: Record<string, string> = {
  collections: "Collection",
  status: "Status there",
  star_rating: "Rating",
  created_date: "Created",
  responsive_updated: "Last updated",
  written_for: "Written for",
  library_tags: "Library tags",
  tags: "Tags",
  project_name: "Project",
  section_name: "Section",
};

function fieldValue(k: string, v: unknown): React.ReactNode {
  if (k === "star_rating" && /^\d$/.test(String(v))) return `${v} of 5`;
  if (k === "status" && typeof v === "string") return v.charAt(0) + v.slice(1).toLowerCase();
  if ((k === "created_date" || k === "responsive_updated") && typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) return dayMonthYear(v);
  return Array.isArray(v) ? v.join(", ") : String(v);
}

/** D-257: source fields the side column says in Tags and Dates instead. */
const MOVED = new Set(["tags", "library_tags", "collections", "created_date", "responsive_updated"]);

/** Source fields a person reads, in words: objects are the passes' bookkeeping and stay out. */
function sourceFields(metadata: Record<string, unknown>, skip?: Set<string>): Array<[string, React.ReactNode]> {
  const out: Array<[string, React.ReactNode]> = [];
  const labels = metadata.labels as Record<string, string> | undefined;
  if (labels && typeof labels === "object") for (const [k, v] of Object.entries(labels)) if (v) out.push([label(k), v]);
  for (const [k, v] of Object.entries(metadata)) {
    if (HIDDEN.has(k) || skip?.has(k) || v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length)) continue;
    if (typeof v === "object" && !(Array.isArray(v) && v.every((x) => typeof x !== "object"))) continue;
    out.push([FIELD_NAMES[k] ?? label(k), fieldValue(k, v)]);
  }
  const retitled = metadata.retitled as { from?: string } | undefined;
  if (retitled?.from) out.push(["Asked as", retitled.from]);
  const blanks = metadata.blanks as string[] | undefined;
  if (blanks?.length) out.push(["Blanks to fill", blanks.join(", ")]);
  if (metadata.older_reference) out.push(["Reference", "An older client reference"]);
  return out;
}

/**
 * Plain lines above the tabs for what a writer must know before using the entry: only
 * the ones that apply. Replaces the seven-question grid, whose cells mostly read "Nothing".
 */
export function EntryNotices({
  item,
  conditions,
  replacedBy,
  verdict,
}: {
  item: Item;
  conditions?: string | null;
  replacedBy?: { id: string; title: string } | null;
  /** D-071: an expert's verdict through a review link that no trust decision has followed yet. */
  verdict?: ExpertVerdict | null;
}) {
  const gone = (item.metadata as { not_in_export?: { at?: string } } | null)?.not_in_export;
  const alert = (item.metadata as { alert?: string } | null)?.alert;
  const limit = usageLimit(item.trust_status, conditions ?? null);
  const replaced = replacedBy || item.metadata?.superseded_by || item.trust_status === "superseded";
  const mark = restrictedOf(item.metadata);
  if (!gone && !alert && !limit && !replaced && !verdict && !mark) return null;
  return (
    <div className="-mt-2 flex max-w-[88ch] flex-col gap-2 text-table text-pretty">
      {limit && <p>{limit}</p>}
      {replaced && (
        <p>
          {replacedBy ? (
            <>
              Replaced by <TextLink href={`/content/${replacedBy.id}`}>{replacedBy.title}</TextLink>. Drafting uses that one.
            </>
          ) : item.metadata?.superseded_by ? (
            "A newer version of this document is on file."
          ) : (
            "Replaced. The newer entry isn't linked yet."
          )}
        </p>
      )}
      {verdict && (
        <p role="note" className="rounded-sm border border-border bg-surface-subtle px-3 py-2">
          Through a review link, {shortDate(verdict.at)}: {verdictLine(verdict)}
          {verdict.version && verdict.version !== item.version ? ` The entry is now at version ${item.version}.` : ""}{" "}
          {expertHold(item.metadata as Record<string, unknown> | null) ? "Drafts leave it out until the owner records a decision." : "Nothing changes until the owner records a decision."}{" "}
          <TextLink href="?decide=1" scroll={false}>
            Record it
          </TextLink>
        </p>
      )}
      {gone && (
        <p role="note" className="rounded-sm border border-border bg-surface-subtle px-3 py-2">
          Not in the final Responsive export{gone.at ? ` (${shortDate(gone.at)})` : ""}: it was deleted or replaced there. Check it before using it.
        </p>
      )}
      {alert && (
        <p role="note" className="rounded-sm border border-border bg-surface-subtle px-3 py-2">
          Note for reuse: {alert}
        </p>
      )}
      {mark && (
        <p role="note" className="rounded-sm border border-border bg-surface-subtle px-3 py-2">
          Restricted: {restrictedWords(mark)}. Drafts can still use it where the question calls for it, and every draft that cites it says so for the reviewer.
        </p>
      )}
    </div>
  );
}

export function SideFacts({
  item,
  roster,
  owner,
  tags,
  cadence,
  refine,
  cleanup,
  unfold,
  recheck,
  alsoReview = [],
  restricted,
  oneClient,
  use,
  dates,
}: {
  item: Item;
  roster: Map<string, string>;
  owner?: React.ReactNode;
  tags?: React.ReactNode;
  /** The policy's recheck cadence for the entry's topics, and its next date. */
  cadence?: { months: number; due: string | null; overdue: boolean };
  refine?: RefineNotes | null;
  /** Every cleanup flag on the entry, open and settled. */
  cleanup?: CleanupLine[];
  unfold?: React.ReactNode;
  /** The in-place editor for the recheck date and cadence, for a person who can change them. */
  recheck?: React.ReactNode;
  /** Functions that also review this entry's topics (moved here from the header line). */
  alsoReview?: string[];
  /** D-141: the in-place editor for the restricted mark, for a person who can change it. */
  restricted?: React.ReactNode;
  /** D-213: the in-place editor for whether it was written for one client. */
  oneClient?: React.ReactNode;
  /** D-256: Responsive's count plus each bid sent since. Without it, Responsive's count alone. */
  use?: Used;
  /** D-257: last used, created, last reviewed and last updated, said once here. */
  dates?: EntryDates;
}) {
  // A SharePoint document's fields are on its document card.
  const enrichment = (item.metadata as { enrichment?: EnrichmentMeta } | null)?.enrichment;
  const heavy = (item.metadata as { heavy_use?: { since?: string; min_uses?: number } } | null)?.heavy_use;
  const counted = use ?? usedOf(item, undefined);
  const used = usedWords(counted, item.origin);
  const mark = restrictedOf(item.metadata);
  // Responsive's own tags sit under Signet's, once; Dates owns the export's Created and Last updated.
  const responsiveTags = tags && item.origin !== "document_library" ? sourceTags(item.metadata as Record<string, unknown> | null) : [];
  const fields = item.origin === "document_library" ? [] : sourceFields((item.metadata ?? {}) as Record<string, unknown>, dates ? MOVED : undefined);
  return (
    <div className="flex flex-col gap-5 text-table">
      {/* D-258 part 4: what the entry is, how it's used, its dates, its review, then where it came from. */}
      <section aria-labelledby="details-h">
        <h2 id="details-h" className="mb-1.5 text-meta font-semibold text-muted-foreground">
          Details
        </h2>
        <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
          <Fact k="Owner">{owner ?? (item.owner_id ? actorName(item.owner_id, roster) : missing("No owner yet"))}</Fact>
        </dl>
        {tags && <div className="mt-1.5">{tags}</div>}
        {responsiveTags.length > 0 && (
          <dl className="mt-1.5 grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 text-muted-foreground">
            <Fact k="Responsive tags">
              <span className="text-pretty">{responsiveTags.join(", ")}</span>
            </Fact>
          </dl>
        )}
      </section>
      <section aria-labelledby="use-h">
        <h2 id="use-h" className="mb-1.5 text-meta font-semibold text-muted-foreground">
          Use
        </h2>
        <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
          <Fact k="Used">
            {used ?? missing("No use recorded")}
            {/* With Dates on the page, the last use is said there (D-257). */}
            {used && !dates && counted.last ? `, last ${shortDate(counted.last)}` : ""}
            {heavy?.min_uses ? <span className="block text-muted-foreground">{`${heavy.min_uses} or more times since ${heavy.since ? dayMonthYear(heavy.since) : "last year"}`}</span> : null}
          </Fact>
          <Fact k="From">{(item.metadata as { uploaded?: unknown } | null)?.uploaded ? "Added in the app" : originLabel(item.origin)}</Fact>
        </dl>
      </section>
      {dates && (
        <section aria-labelledby="dates-h">
          <h2 id="dates-h" className="mb-1.5 text-meta font-semibold text-muted-foreground">
            Dates
          </h2>
          <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
            <Fact k="Last used">{dates.used ? `${shortDate(dates.used)}${dates.usedInResponsive ? ", in Responsive" : ""}` : missing("No use recorded")}</Fact>
            <Fact k="Created">
              {/* One line: the source's date, else when it came in. */}
              {shortDate(dates.created) ? `${shortDate(dates.created)}${dates.added ? `, imported ${shortDate(dates.added)}` : ""}` : dates.added ? `Imported ${shortDate(dates.added)}` : missing("Not recorded")}
            </Fact>
            <Fact k="Last reviewed">
              {/* The header's trust chip and Reviews say what Signet decided; a Responsive date is said as Responsive's. */}
              {dates.reviewedInResponsive ? (
                <>
                  {missing("Not reviewed in Signet")}
                  <span className="block text-muted-foreground">{`${shortDate(dates.reviewed)}, in Responsive`}</span>
                </>
              ) : (
                (shortDate(dates.reviewed) ?? missing("Not reviewed yet"))
              )}
            </Fact>
            <Fact k="Last updated">{shortDate(dates.updated) ?? missing("No change recorded")}</Fact>
          </dl>
        </section>
      )}
      <section aria-labelledby="governance-h">
        <h2 id="governance-h" className="mb-1.5 text-meta font-semibold text-muted-foreground">
          Review
        </h2>
        <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
          <Fact k="Rechecked">
            {cadence && isEntryCadence(item.review_cadence)
              ? `${cadenceWords(cadence.months)}, set for this entry`
              : item.review_cadence
                ? label(item.review_cadence)
                : cadence
                  ? `${cadenceWords(cadence.months)}, ${item.domain_tags.length ? "by policy for its topic" : "the policy default"}`
                  : missing("Not set")}
          </Fact>
          {/* Only an approved entry has a recheck date; the row says nothing on the others. */}
          {APPROVED.has(item.trust_status) && (
            <Fact k="Next recheck">
              {cadence?.due ? (
                <span className={cadence.overdue ? "text-destructive" : undefined}>
                  {shortDate(cadence.due)}
                  {cadence.overdue ? ", overdue" : ""}
                </span>
              ) : (
                missing("Not set")
              )}
            </Fact>
          )}
          {recheck && (
            <>
              <dt className="sr-only">Change recheck</dt>
              <dd className="col-start-2 flex flex-col">{recheck}</dd>
            </>
          )}
          {alsoReview.length > 0 && <Fact k="Also needs review by">{new Intl.ListFormat("en", { type: "conjunction" }).format(reviewTeams(alsoReview))}</Fact>}
          {/* Rule 7: "No" is the norm, so the row shows only when it is set. One client is a cleanup line below, with who marked it and when; the acts share one line. */}
          {mark && <Fact k="Restricted"><span className="text-pretty">Yes, {restrictedWords(mark)}</span></Fact>}
          {(restricted || oneClient) && (
            <>
              <dt className="sr-only">Marks on this entry</dt>
              <dd className="col-start-2 flex flex-wrap gap-x-3 gap-y-2">
                {restricted}
                {oneClient}
              </dd>
            </>
          )}
        </dl>
      </section>
      <RefineFacts id={item.content_item_id} r={refine ?? null} unfold={unfold} lines={cleanup} />
      {enrichment && <EnrichmentFacts e={enrichment} />}
      {fields.length > 0 && (
        <section aria-labelledby="meta-h">
          <h2 id="meta-h" className="mb-1.5 text-meta font-semibold text-muted-foreground">
            {item.origin === "responsive_export" ? "From Responsive" : "Source fields"}
          </h2>
          <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
            {fields.map(([k, v]) => (
              <Fact key={k} k={k}>
                {v}
              </Fact>
            ))}
          </dl>
        </section>
      )}
      <details className="group">
        <summary className="cursor-pointer text-meta text-muted-foreground hover:text-foreground outline-none focus-visible:focus-ring">Technical</summary>
        <dl className="mt-1.5 grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
          <Fact k="Version">
            <span className="tabular-nums">{item.version}</span>
          </Fact>
          <Fact k="Length">
            <span className="tabular-nums">{fmt(item.content_text_or_reference.length)} characters</span>
          </Fact>
          {item.origin_ref && (
            <Fact k="Origin ref">
              <span className="font-mono text-meta">{item.origin_ref}</span>
            </Fact>
          )}
          {typeof (item.metadata as { export_file?: unknown } | null)?.export_file === "string" && <Fact k="Export file">{String((item.metadata as { export_file: string }).export_file)}</Fact>}
          <Fact k="Id">
            <span className="block truncate font-mono text-meta" title={item.content_item_id}>
              {item.content_item_id}
            </span>
          </Fact>
        </dl>
      </details>
    </div>
  );
}
