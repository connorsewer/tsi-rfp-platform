import { ArrowRight, Download, ExternalLink } from "lucide-react";
import { Fragment } from "react";
import { buttonVariants } from "@/components/ui/button";
import Link from "next/link";
import { rfpShortName } from "@/components/rfp/short-name";
import { label } from "@/components/rfp/labels";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { RichBlocks, RichInline, type Leaf } from "@/components/tsi/rich-text";
import { encode } from "@/components/tsi/governance-map";
import type { ContentDetail, LedgerRow, RefineNotes, SourceRow, UsageRow } from "@/lib/library/detail";
import { mustAlsoReview } from "@/lib/library/detail";
import { stalenessOf, type Staleness } from "@/lib/library/staleness";
import { withTables } from "@/lib/library/answer-tables";
import { actorName } from "@/lib/shell/people";
import { fmt, lobText, originLabel, plural, shelfLabel, shortDate, topicLabel } from "../labels";

type Item = ContentDetail["item"];

export function TrustChip({ status, by }: { status: string; by?: string | null }) {
  const e = encode("trust", status);
  return <GovernanceChip family={e.family} label={e.label} icon={e.icon} by={by} />;
}

function dateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

const APPROVED = new Set(["approved_trusted", "approved_with_conditions"]);

function canIUse(item: Item, conditions: string | null): string {
  switch (item.trust_status) {
    case "approved_trusted":
      return "Yes: approved";
    case "approved_with_conditions":
      return conditions ? `Yes, if: ${conditions}` : "Yes, with conditions in the latest review";
    case "imported_unreviewed":
      return "Not yet: unreviewed";
    case "review_needed":
      return "Not yet: in review";
    case "stale":
      return "Not now: stale, needs a fresh review";
    case "reference_only":
      return "For background only, not in answers";
    case "opportunity_specific":
      return "Only for the RFP it was written for";
    case "superseded":
      return "No: replaced by a newer item";
    case "archived":
      return "No: archived";
    case "rejected":
      return "No: rejected";
    default:
      return label(item.trust_status);
  }
}

/** content-detail.md: seven questions, each answered in a sentence. */
export function SevenQuestions({ detail }: { detail: ContentDetail }) {
  const { item, sources, roster, conditions } = detail;
  const reviewer = actorName(item.approver_id, roster);
  const review = mustAlsoReview(item.domain_tags);
  const cells: Array<[string, string]> = [
    ["Can I use it?", canIUse(item, conditions)],
    ["For whom", item.line_of_business_tags.length ? `${lobText(item.line_of_business_tags)}${item.line_of_business_tags.length <= 3 ? " LOB" : ""}` : "Any line of business"],
    ["Approved by", APPROVED.has(item.trust_status) && item.approver_id ? `${reviewer}${item.last_reviewed_at ? `, ${shortDate(item.last_reviewed_at)}` : ""}` : "Nobody yet"],
    ["Proof", sources.length ? plural(sources.length, "source") : "0 sources"],
    ["Checked", item.last_reviewed_at ? `${shortDate(item.last_reviewed_at)}${item.approver_id ? ` by ${reviewer}` : ""}` : "Never"],
    [
      "Replaced by",
      item.metadata?.superseded_by
        ? "A newer version of this document"
        : item.trust_status === "superseded"
          ? "Replaced; the newer item isn't linked yet"
          : detail.refine?.duplicate_of
            ? "An answer that says the same"
            : "Nothing",
    ],
    ["Must also review", review.length ? `${review.join(", ")} (by topic)` : "Nobody by rule"],
  ];
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(132px,1fr))] overflow-hidden rounded-md border border-border bg-surface">
      {cells.map(([k, v]) => (
        <div key={k} className="min-w-0 border-r border-b border-border px-3 py-2.5 -mr-px -mb-px">
          <dt className="text-xs text-muted-foreground">{k}</dt>
          <dd className="mt-0.5 line-clamp-2 text-[13px] leading-[18px]" title={v}>
            {v}
          </dd>
        </div>
      ))}
    </dl>
  );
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
}

const dayMonthYear = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1_048_576) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

/** A SharePoint document on a library shelf: what it is, whose, good until when, and the file. */
export function DocumentCard({ item, now = new Date() }: { item: Item; now?: Date }) {
  const m = (item.metadata ?? {}) as DocumentMeta;
  if (!m.file) return null;
  const expired = !!m.valid_through && m.valid_through < now.toISOString().slice(0, 10);
  const href = `/content/${item.content_item_id}/file`;
  const facts: Array<[string, React.ReactNode]> = [
    ["Document", m.doc_type_label ?? "Document"],
    ["For", m.entity ?? "TSI"],
    ...(m.person ? ([["Person", m.person]] as Array<[string, React.ReactNode]>) : []),
    [
      "Valid through",
      m.valid_through ? (
        <span className={expired ? "font-medium text-destructive" : undefined}>
          {dayMonthYear(m.valid_through)}
          {expired ? " (expired)" : ""}
        </span>
      ) : m.year ? (
        `Dated ${m.dated ? dayMonthYear(m.dated) : m.year}; no expiry in the filename`
      ) : (
        <span className="text-tertiary">No date in the filename</span>
      ),
    ],
    ["Shelf", shelfLabel(m.shelf ?? "documents")],
    ["SharePoint path", <span key="p" className="font-mono text-xs">{m.file.relative_path}</span>],
    ["File", `${fileSize(m.file.size_bytes)}${m.page_count ? `, ${plural(m.page_count, "page")}` : ""}`],
  ];
  return (
    <section aria-labelledby="doc-h" className="mb-5 rounded-md border border-border bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 id="doc-h" className="min-w-0 text-sm font-semibold break-words">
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
        </div>
      </div>
      <dl className="mt-3 grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
        {facts.map(([k, v]) => (
          <Fact key={k} k={k}>
            {v}
          </Fact>
        ))}
      </dl>
      {(m.superseded_by || m.looks_old || m.text_note) && (
        <ul className="mt-3 flex flex-col gap-1 border-t border-border pt-3 text-[13px] text-muted-foreground">
          {m.superseded_by && (
            <li>
              A newer version is on file.{" "}
              <Link href={`/content/${m.superseded_by}`} className="text-foreground underline underline-offset-2">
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

export function ContentPanel({ item }: { item: Item }) {
  const body = item.content_text_or_reference;
  const images: Leaf = (t, key) => <Fragment key={key}>{withImages(t, item)}</Fragment>;
  return (
    <div className="reading">
      <DocumentCard item={item} />
      {item.origin === "document_library" && body.trim() && <h2 className="mb-2 text-xs text-muted-foreground">Text from the file</h2>}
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
              <div key={`${i}.${j}`} className="mb-4 overflow-x-auto last:mb-0">
                <table className="w-full border-collapse text-sm">
                  <tbody>
                    {part.map((row, r) => (
                      <tr key={r} className="border-b border-border align-top">
                        {row.map((cell, c) => {
                          const Cell = r === 0 ? "th" : "td";
                          return (
                            <Cell key={c} className={`px-2 py-1.5 text-left whitespace-pre-wrap ${r === 0 ? "font-medium text-foreground" : ""}`}>
                              <RichInline text={cell} leaf={images} />
                            </Cell>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ),
          )
        }
      />
    </div>
  );
}

/** D-045: `[image N]` in an imported answer shows the picture the export carried, when there is one. */
function withImages(text: string, item: Item) {
  const images = (item.metadata as { images?: ({ mime?: string } | null)[] }).images;
  if (!images?.length) return text;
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

export function EvidenceList({ sources }: { sources: SourceRow[] }) {
  if (!sources.length) {
    return <p className="text-sm text-muted-foreground">No sources recorded. Imported answers carry none until an owner adds them.</p>;
  }
  return (
    <ul className="divide-y divide-border rounded-md border border-border bg-surface">
      {sources.map((s) => (
        <li key={s.source_reference_id}>
          <Link href={`?tab=evidence&ev=ref:${s.source_reference_id}`} scroll={false} className="block px-3.5 py-2.5 hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus">
            <div className="flex items-center gap-2 text-[13px]">
              <span className="text-foreground">{label(s.locator_type)}</span>
              <span className="font-mono text-xs text-muted-foreground">{s.locator_value}</span>
              <span className="ml-auto text-xs text-tertiary">
                {actorName(s.captured_by)} · {shortDate(s.captured_at)}
              </span>
            </div>
            {s.evidence_text && <p className="mt-1 line-clamp-3 text-[13px] text-muted-foreground">{s.evidence_text}</p>}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function UsagePanel({ usage, usageCount, lastUsed }: { usage: UsageRow[]; usageCount: number | null; lastUsed: string | null }) {
  return (
    <div>
      <p className="mb-3 text-sm">
        {usageCount ? `Used ${plural(usageCount, "time")} before this tool` : "No use recorded before this tool"}
        {usageCount && lastUsed ? <span className="text-muted-foreground">, last on {shortDate(lastUsed)}</span> : null}
        <span className="text-muted-foreground"> (Responsive export).</span>
      </p>
      {usage.length === 0 ? (
        <p className="text-sm text-muted-foreground">No RFP in this tool has drawn on it yet.</p>
      ) : (
        <div className="overflow-hidden rounded-md border border-border">
          <table className="w-full table-fixed border-separate border-spacing-0 text-[13px] leading-[18px]">
            <thead>
              <tr>
                {["RFP", "Requirement", "Cited", "Edited after", "Date"].map((h, i) => (
                  <th key={h} scope="col" className={`h-[30px] border-b border-border bg-surface-subtle px-(--cell-px) text-left text-xs font-normal text-muted-foreground ${["w-auto", "w-[34%]", "w-[130px]", "w-[96px]", "w-[92px]"][i]}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="bg-surface">
              {usage.map((u) => (
                <tr key={u.retrieval_snapshot_id} className="hover:bg-surface-hover">
                  <td className="h-(--row-h) truncate border-b border-border px-(--cell-px)">
                    <Link href={`/rfps/${u.rfp_id}/drafting`} className="text-link hover:underline">
                      {u.rfp ? rfpShortName(u.rfp) : "Unknown RFP"}
                    </Link>
                  </td>
                  <td className="truncate border-b border-border px-(--cell-px)" title={u.requirement_text ?? undefined}>
                    {u.requirement_label && <span className="mr-1.5 font-mono text-xs">{u.requirement_label}</span>}
                    <span className="text-muted-foreground">{u.requirement_text ?? ""}</span>
                  </td>
                  <td className="truncate border-b border-border px-(--cell-px)">{u.cited ? "Cited" : "Seen, not cited"}</td>
                  <td className="truncate border-b border-border px-(--cell-px)">{u.edited === null ? <span className="text-tertiary">No answer</span> : u.edited ? "Yes" : "No"}</td>
                  <td className="truncate border-b border-border px-(--cell-px) tabular-nums">{shortDate(u.at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function ReviewsPanel({ ledger, roster }: { ledger: LedgerRow[]; roster: Map<string, string> }) {
  if (!ledger.length) {
    return <p className="text-sm text-muted-foreground">No trust decisions yet. Imported items read Unreviewed until a named reviewer records one.</p>;
  }
  return (
    <ol className="divide-y divide-border rounded-md border border-border bg-surface">
      {ledger.map((l) => (
        <li key={l.ledger_id} className="px-3.5 py-3">
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <TrustChip status={l.from_trust_status} />
            <ArrowRight aria-label="to" className="size-3.5 text-tertiary" />
            <TrustChip status={l.to_trust_status} by={actorName(l.actor_id, roster)} />
            <time dateTime={l.at} className="ml-auto text-xs text-tertiary tabular-nums">
              {dateTime(l.at)}
            </time>
          </div>
          {l.note && <p className="mt-1.5 text-[13px] whitespace-pre-wrap">{l.note}</p>}
        </li>
      ))}
    </ol>
  );
}

function Fact({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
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
 * D-020 tagging pass: what the models proposed, labeled as suggestions. Only topics at 0.8+ were
 * applied. The out-of-date line is the one read of the current text (A-05), whoever asked it.
 */
function EnrichmentFacts({ e, stale }: { e?: EnrichmentMeta; stale: Staleness | null }) {
  const odds = (p: number | null) => (p !== null ? ` (${pct(p)})` : "");
  return (
    <section aria-labelledby="ai-h">
      <h2 id="ai-h" className="mb-1.5 text-xs text-muted-foreground">
        {e ? "Suggested by the tagging pass" : "Read by Jev"}, {shortDate(e?.at ?? stale?.at)}
      </h2>
      <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
        {e?.summary && <Fact k="Summary">{e.summary}</Fact>}
        {e?.topic_suggestion && e.topic_suggestion.value !== "none" && (
          <Fact k="Topic">
            {topicLabel(e.topic_suggestion.value)} ({pct(e.topic_suggestion.probability)}){e.topics_added.length ? ", added to the tags" : ""}
          </Fact>
        )}
        {e?.lob_suggestion && (
          <Fact k="Line of business">
            {lobText([e.lob_suggestion.value])} ({pct(e.lob_suggestion.probability)})
          </Fact>
        )}
        {e?.doc_type_suggestion && <Fact k="Document type">{`${label(e.doc_type_suggestion.value)} (${pct(e.doc_type_suggestion.probability)})`}</Fact>}
        {e?.issuer && <Fact k="Issuer">{e.issuer}</Fact>}
        {e?.client_specific_probability != null && (
          <Fact k="One client">
            {e.client_specific ? `Likely written for one client (${pct(e.client_specific_probability)}); drafting ranks it lower` : `No (${pct(e.client_specific_probability)})`}
          </Fact>
        )}
        {stale && (
          <Fact k="Out of date">
            {stale.stale ? <span className="text-destructive">Likely{odds(stale.probability)}; check the dates and figures</span> : `Unlikely${odds(stale.probability)}`}
          </Fact>
        )}
      </dl>
    </section>
  );
}

const QUALITY_WORDS: Record<string, string> = {
  empty: "No answer text. Drafting skips it.",
  pointer_only: "Only points elsewhere (\u201csee attached\u201d). Drafting skips it.",
};

/** D-027 refine pass: duplicates folded into one answer, answers that disagree, and thin answers. */
function RefineFacts({ r, unfold }: { r: RefineNotes; unfold?: React.ReactNode }) {
  const link = (x: { id: string; title: string }) => (
    <Link href={`/content/${x.id}`} className="text-foreground underline underline-offset-2">
      {x.title.trim().replace(/[.?!:;]+$/, "")}
    </Link>
  );
  return (
    <section aria-labelledby="refine-h">
      <h2 id="refine-h" className="mb-1.5 text-xs text-muted-foreground">
        Library cleanup
      </h2>
      <ul className="flex flex-col gap-1.5">
        {r.duplicate_of && (
          <li>
            Says the same as {link(r.duplicate_of)}. Drafting uses that one. {unfold}
          </li>
        )}
        {r.variants.length > 0 && (
          <li>
            {plural(r.variants.length, "other entry", "other entries")} {r.variants.length === 1 ? "says" : "say"} the same thing and {r.variants.length === 1 ? "is" : "are"} folded into this one, so {r.variants.length === 1 ? "its" : "their"} wording finds it too:{" "}
            {r.variants.slice(0, 5).map((v, i) => (
              <span key={v.id}>
                {i > 0 && "; "}
                {link(v)}
              </span>
            ))}
            {r.variants.length > 5 && ` and ${r.variants.length - 5} more`}.
          </li>
        )}
        {r.conflicts.map((c) => (
          <li key={c.id}>
            <span className="text-destructive">Gives different facts</span> from {link(c)} for the same question ({pct(c.probability)}). Keep the current one and reject the other.
          </li>
        ))}
        {r.quality.map((q) => (QUALITY_WORDS[q] ? <li key={q}>{QUALITY_WORDS[q]}</li> : null))}
        {r.facts.map((f, i) => (
          <li key={`f${i}`}>
            <span className="text-destructive">{f.verdict === "blocked" ? "May not be claimed" : f.verdict === "red" ? "Check this figure" : "Check this claim"}</span>: {f.detail}
          </li>
        ))}
        {r.family &&
          (r.family.main ? (
            <li>
              Answers the same question as {link(r.family.main)}, the main answer of {r.family.size}. Review it against that one.
            </li>
          ) : (
            <li>
              The main answer of {r.family.size} that answer this question. Review it first; the others are versions of it
              {r.family.others.length > 0 && (
                <>
                  :{" "}
                  {r.family.others.map((v, i) => (
                    <span key={v.id}>
                      {i > 0 && "; "}
                      {link(v)}
                    </span>
                  ))}
                  {r.family.size - 1 > r.family.others.length && ` and ${r.family.size - 1 - r.family.others.length} more`}
                </>
              )}
              .
            </li>
          ))}
      </ul>
    </section>
  );
}

export function SideFacts({ item, roster, owner, refine, unfold }: { item: Item; roster: Map<string, string>; owner?: React.ReactNode; refine?: RefineNotes | null; unfold?: React.ReactNode }) {
  // A SharePoint document's fields are on its document card.
  const HIDDEN = new Set(["enrichment", "stale_read", "edited_in_app", "refine", "refine_judged", "refine_keep_separate"]);
  const meta = item.origin === "document_library" ? [] : Object.entries(item.metadata ?? {}).filter(([k, v]) => !HIDDEN.has(k) && v !== null && v !== undefined && v !== "");
  const enrichment = (item.metadata as { enrichment?: EnrichmentMeta } | null)?.enrichment;
  const stale = stalenessOf(item);
  return (
    <div className="flex flex-col gap-5 text-[13px]">
      <section aria-labelledby="owner-h">
        <h2 id="owner-h" className="mb-1.5 text-xs text-muted-foreground">
          Owner
        </h2>
        {owner ?? <p>{item.owner_id ? actorName(item.owner_id, roster) : "No owner yet"}</p>}
      </section>
      <section aria-labelledby="gov-h">
        <h2 id="gov-h" className="mb-1.5 text-xs text-muted-foreground">
          Governance
        </h2>
        <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
          <Fact k="Review cadence">{item.review_cadence ? label(item.review_cadence) : missing("Not set")}</Fact>
          <Fact k="Next review">{shortDate(item.next_review_due_at) ?? missing("Not set")}</Fact>
          <Fact k="Origin">{originLabel(item.origin)}</Fact>
          <Fact k="Origin ref">{item.origin_ref ? <span className="font-mono text-xs">{item.origin_ref}</span> : missing("None")}</Fact>
          <Fact k="Used">{item.usage_count ? `${plural(item.usage_count, "time")}${item.last_used_at ? ` · last ${shortDate(item.last_used_at)}` : ""}` : missing("Not used yet")}</Fact>
          <Fact k="Topic">{item.domain_tags.length ? item.domain_tags.map(topicLabel).join(", ") : missing("No topic")}</Fact>
          <Fact k="Version">
            <span className="tabular-nums">{item.version}</span>
          </Fact>
          <Fact k="Length">
            <span className="tabular-nums">{fmt(item.content_text_or_reference.length)} characters</span>
          </Fact>
          <Fact k="Content hash">
            <span className="block truncate font-mono text-xs" title={item.content_hash}>
              {item.content_hash}
            </span>
          </Fact>
          <Fact k="Id">
            <span className="block truncate font-mono text-xs" title={item.content_item_id}>
              {item.content_item_id}
            </span>
          </Fact>
        </dl>
      </section>
      {refine && <RefineFacts r={refine} unfold={unfold} />}
      {(enrichment || stale) && <EnrichmentFacts e={enrichment} stale={stale} />}
      {meta.length > 0 && (
        <section aria-labelledby="meta-h">
          <h2 id="meta-h" className="mb-1.5 text-xs text-muted-foreground">
            {item.origin === "responsive_export" ? "Responsive fields" : "Source fields"}
          </h2>
          <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
            {meta.map(([k, v]) => (
              <Fact key={k} k={label(k)}>
                {Array.isArray(v) ? v.join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v)}
              </Fact>
            ))}
          </dl>
        </section>
      )}
    </div>
  );
}
