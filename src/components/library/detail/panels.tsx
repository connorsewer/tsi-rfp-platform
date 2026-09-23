import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { rfpShortName } from "@/components/rfp/short-name";
import { label } from "@/components/rfp/labels";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import type { ContentDetail, LedgerRow, SourceRow, UsageRow } from "@/lib/library/detail";
import { mustAlsoReview } from "@/lib/library/detail";
import { actorName } from "@/lib/shell/people";
import { fmt, lobText, originLabel, plural, shortDate, topicLabel } from "../labels";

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
    ["Replaced by", item.trust_status === "superseded" ? "Replaced; the newer item isn't linked yet" : "Nothing"],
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

export function ContentPanel({ item }: { item: Item }) {
  const paragraphs = item.content_text_or_reference.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  return (
    <div className="reading">
      {paragraphs.map((p, i) => (
        <p key={i} className="mb-4 whitespace-pre-wrap last:mb-0">
          {p}
        </p>
      ))}
    </div>
  );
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
                  <td className="truncate border-b border-border px-(--cell-px)">{u.cited ? "Cited" : "Frozen set only"}</td>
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
export function SideFacts({ item, roster, owner }: { item: Item; roster: Map<string, string>; owner?: React.ReactNode }) {
  const meta = Object.entries(item.metadata ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== "");
  return (
    <div className="flex flex-col gap-5 text-[13px]">
      <section aria-labelledby="owner-h">
        <h2 id="owner-h" className="mb-1.5 text-xs text-muted-foreground">
          Owner
        </h2>
        {owner ?? <p>{item.owner_id ? actorName(item.owner_id, roster) : "No owner yet"}</p>}
        {!item.owner_id && <p className="mt-0.5 text-xs text-tertiary">Owners by rule haven&apos;t run on the library yet.</p>}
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
