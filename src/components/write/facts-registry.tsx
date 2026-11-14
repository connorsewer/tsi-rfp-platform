"use client";

import { parseAsString, useQueryStates } from "nuqs";
import { useRef, useState } from "react";
import { useKeys } from "@/components/shell/keymap";
import { FindField } from "@/components/tsi/list-toolbar";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { PendingApproval } from "@/components/tsi/pending-approval";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow, TableRowHead } from "@/components/ui/table";
import type { FactUse, Proof, ProofKind, RegistryViewRow } from "@/lib/governance/registry";
import type { FactProposal } from "@/lib/facts/proposals";
import type { StewardState, Stewardship } from "@/lib/facts/stewardship";
import { monthDay } from "@/lib/format/date";
import type { FactLinkCount } from "@/lib/library/fact-links";
import { ROLE } from "@/lib/design/roles";
import { registryFacts } from "@/lib/facts/registry-facts";
import { FactProposals } from "./fact-proposals";
import { cn } from "@/lib/utils";
import { Tip } from "@/components/tsi/tip";
import { TextLink, LINK_INLINE } from "@/components/tsi/text-link";


/**
 * `library`: D-085, the library answers that state the fact, and how many of them disagree; `disagreeing` names
 * those answers so the count opens them. `steward`: D-101, who keeps it true.
 */
export type RegistryRow = RegistryViewRow & { proof: Proof; used: FactUse[]; library?: FactLinkCount; disagreeing?: Array<{ id: string; title: string }>; steward: Stewardship };

const CHECK_WORD: Record<StewardState, string> = { due: "Due for a check", unowned: "No owner", current: "Checked" };

/** D-101: when the owner last said it holds, or since when a check is due. */
function checkLine(s: Stewardship): { text: string; due: boolean } {
  if (s.state === "current") return { text: `Checked ${monthDay(s.checked_at!)}`, due: false };
  if (!s.due_at) return { text: "Never checked", due: s.state === "due" };
  const since = Date.parse(s.due_at) <= Date.now();
  return { text: since ? `Due since ${monthDay(s.due_at)}` : `Checked ${monthDay(s.checked_at!)}`, due: since && s.state === "due" };
}

const PROOF_WORD: Record<ProofKind, string> = {
  verified: "Verified",
  external_safe: "External-safe",
  needs_verification: "Needs verification",
  pending: "Pending sign-off",
  other: "Other",
};

/**
 * "registry" -> "Registry"; "D1 overlay, pending sign-off" -> "Decision record". A decision id ("D1") is
 * the team's shorthand, not a word a reader knows. The proof column says the rest.
 */
const sourceWord = (s: string) => {
  const head = s.split(",")[0].trim();
  if (/^D\d+\b/.test(head)) return "Decision record";
  return head[0].toUpperCase() + head.slice(1);
};

/** What the number check found in an answer that states the fact, said beside its link. A match says nothing. */
const USE_WORD: Record<FactUse["verdict"], string> = { green: "", amber: "unconfirmed", red: "differs", blocked: "blocked" };
const USE_TITLE: Record<FactUse["verdict"], (label: string) => string> = {
  green: (l) => `Answer ${l} states this fact and matches it`,
  amber: (l) => `Answer ${l} states this fact, but the number check could not confirm it`,
  red: (l) => `Answer ${l} states a figure that differs from this fact. Open it to fix the answer`,
  blocked: (l) => `Answer ${l} states a figure the registry blocks. Open it to fix the answer`,
};

/** Rule 7, plan PR 7: the column's norm (the most common proof, when it is one that supports) is said once, in the header; its rows draw blank and only the rows that differ wear a chip. */
function ProofCell({ row, norm }: { row: RegistryRow; norm: ProofKind | null }) {
  const { proof } = row;
  // The blank norm reads to a screen reader as the chip it replaces does (rule 7).
  if (proof.kind === norm) return <span data-slot="table-norm" className="sr-only">supports, {proof.label}</span>;
  if (proof.kind === "pending")
    return <PendingApproval approver={proof.approver} href={`?ev=fact:${row.fact_id}`} title="The overlay stands in for the registry row until this person signs off. Sign-off happens outside the app." />;
  const family = proof.kind === "verified" || proof.kind === "external_safe" ? "supports" : proof.kind === "needs_verification" ? "unverified" : "neutral";
  return <GovernanceChip family={family} label={proof.label} />;
}

/** The unit as a quiet suffix of the value, unless the value already says it ("91%", "$60B+", "10,000+ agents"). */
function unitSuffix(r: RegistryRow): string | null {
  const u = r.unit?.trim();
  if (!u) return null;
  if (r.value_text.toLowerCase().includes(u.toLowerCase())) return null;
  if (u === "USD" && r.value_text.includes("$")) return null;
  return u;
}

/**
 * docs/ui/pages/write-registry.md (WO-UI-25). The only numbers an answer may reuse, with
 * source and proof, so a writer can see why a number check came back amber or red.
 * Read-only: the registry is rebuilt from the KB, and sign-off happens outside the app.
 */
export function FactsRegistryView({ rfpId, rows, proposals, people, asks, add, summary = "line" }: { rfpId: string | null; rows: RegistryRow[]; proposals: FactProposal[]; people: Array<{ person_id: string; name: string }>; asks?: React.ReactNode; /** D-303: Library › Facts's "Add a fact", a super admin's, at the toolbar's end. */ add?: React.ReactNode; /** "none" when the page's title row already says the count line. */ summary?: "line" | "none" }) {
  const [p, setP] = useQueryStates({ proof: parseAsString, check: parseAsString, q: parseAsString, used: parseAsString, view: parseAsString, ev: parseAsString }, { history: "replace" });
  const proposed = p.view === "proposed";
  const [cursor, setCursor] = useState<string | null>(null);
  const findRef = useRef<HTMLInputElement>(null);

  const q = (p.q ?? "").toLowerCase().trim();
  // Inside an RFP the tab opens on the facts this RFP uses; "all" shows the whole registry.
  // D-101: a check filter asks about the whole registry, not only this RFP's facts.
  const usedHere = !!rfpId && p.used !== "all" && !p.check && rows.some((r) => r.used.length > 0);
  const shown = rows.filter(
    (r) => (!p.proof || r.proof.kind === p.proof) && (!p.check || r.steward.state === p.check) && (!usedHere || r.used.length > 0) && (!q || r.label.toLowerCase().includes(q) || r.value_text.toLowerCase().includes(q)),
  );
  const checkCount = (k: StewardState) => rows.filter((r) => !r.superseded_by && r.steward.state === k).length;
  const checks = (["due", "unowned", "current"] as StewardState[]).filter((k) => checkCount(k) > 0);
  const count = (k: ProofKind) => rows.filter((r) => r.proof.kind === k).length;
  const usedCount = rows.filter((r) => r.used.length > 0).length;
  const proofs = (Object.keys(PROOF_WORD) as ProofKind[]).filter((k) => count(k) > 0);
  const most = [...proofs].sort((a, b) => count(b) - count(a))[0];
  const norm = most === "verified" || most === "external_safe" ? most : null;
  // The norm line names the marks a row can show instead ("unless the row says Needs verification").
  const otherProofs = new Intl.ListFormat("en", { type: "disjunction" }).format(proofs.filter((k) => k !== norm).map((k) => PROOF_WORD[k]));
  // Connor 14 Oct: an Owner column with nobody in it is not drawn; the count line already says how many have no owner.
  const owners = rows.some((r) => !r.superseded_by && r.steward.owner);

  const openFact = (id: string) => {
    setCursor(id);
    void setP({ ev: `fact:${id}` });
  };

  const move = (step: 1 | -1) => {
    const ids = shown.map((r) => r.fact_id);
    const at = cursor ? ids.indexOf(cursor) : -1;
    const next = ids[Math.min(ids.length - 1, Math.max(0, at + step))];
    if (!next) return;
    setCursor(next);
    document.querySelector(`[data-row="${next}"]`)?.scrollIntoView({ block: "nearest" });
  };

  useKeys(
    [
      { keys: "j", moves: true, label: "Next fact", run: () => move(1) },
      { keys: "k", moves: true, label: "Previous fact", run: () => move(-1) },
      {
        keys: "enter",
        moves: true,
        label: "Open the selected fact",
        run: (e) => {
          if (!cursor || (e.target as HTMLElement | null)?.closest?.("button,a,input")) return false;
          openFact(cursor);
        },
      },
      { keys: "u", moves: true, label: "Facts this RFP uses, or all", enabled: !!rfpId, run: () => void setP({ used: usedHere ? "all" : null }) },
      { keys: "/", moves: true, label: "Find", run: () => void findRef.current?.focus() },
    ],
    { group: "Facts registry" },
  );

  if (rows.length === 0) {
    return <p className="px-4 py-8 @xl:px-7 text-table text-muted-foreground">The registry is empty. Rebuild it from the registry file with the import script in the README.</p>;
  }

  return (
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-2 px-4 pt-4 pb-3 @xl:px-7">
        {summary === "line" && <p className={ROLE.count}>{usedHere ? registryFacts(rows.filter((r) => r.used.length > 0), "used in this RFP") : registryFacts(rows)}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {/* Rule 7: a facet with one value is not drawn, unless it is the one filtering. */}
          {(proofs.length > 1 || p.proof) && <FacetMenu name="Proof" value={p.proof} options={proofs} onChange={(v) => void setP({ proof: v, view: null })} labelFor={(k) => PROOF_WORD[k as ProofKind] ?? k} />}
          {(checks.length > 1 || p.check) && <FacetMenu name="Check" value={p.check} options={checks} onChange={(v) => void setP({ check: v, view: null })} labelFor={(k) => CHECK_WORD[k as StewardState] ?? k} />}
          {/* Rule 16: the used-here and proposed toggles are items of one facet menu, not bordered buttons. */}
          {(rfpId || proposals.length > 0 || proposed) && (
            <FacetMenu
              name="Show"
              value={proposed ? "proposed" : usedHere ? "used" : null}
              options={[...(rfpId ? ["used"] : []), ...(proposals.length > 0 || proposed ? ["proposed"] : [])]}
              anyLabel="Every fact"
              tip="Facts this RFP uses, or every fact · U"
              onChange={(v) => void setP(v === "proposed" ? { view: "proposed" } : { view: null, used: v === "used" ? null : "all" })}
              labelFor={(k) => (k === "used" ? `Used in this RFP · ${usedCount}` : `Proposed from the library · ${proposals.length}`)}
            />
          )}
          <FindField ref={findRef} value={p.q ?? ""} onChange={(q) => void setP({ q })} label="Find a fact" />
          {add && <div className="ml-auto">{add}</div>}
        </div>
        {asks}
      </div>
      {proposed ? (
        <FactProposals proposals={proposals} people={people} />
      ) : (
      // On a phone each fact is a phone row (D-286): the fact, its value and source under it, and a Proof mark only on a row
      // that differs from the norm, which the caption over the rows says once.
      <Table scroll="pane" fixed stack inset="page" frameClassName="border-t border-border" aria-label="Facts registry" norms={norm ? [{ column: "Proof", usual: PROOF_WORD[norm], say: otherProofs ? `Proof is ${PROOF_WORD[norm]} unless the row says ${otherProofs}` : undefined }] : undefined}>
        <TableHeader sticky>
          <TableRow>
              {/* Wide enough for the longest name on one line; the cap keeps a long one to two lines. */}
              <TableHead className="w-[18rem] @max-2xl:w-auto">
                Fact
              </TableHead>
              {/* The column a person scans by gets the rest of the width; Proof is a narrow fixed one. */}
              <TableHead hide="2xl" className="w-auto">
                Value
              </TableHead>
              <TableHead hide="4xl" className="w-[28%]">
                Source
              </TableHead>
              {/* The verdict is the last thing a narrow pane drops. As wide as its longest chip, "Needs verification", and no wider:
                  most rows leave it blank (the norm line over the rows says why). */}
              <TableHead className="w-[12rem]" norm={norm ? PROOF_WORD[norm] : undefined}>
                Proof
              </TableHead>
              {owners && (
                <Tip describes text={"Who keeps the fact true, and when they last said it holds"}><TableHead hide="3xl" className="w-[200px]">
                  Owner
                </TableHead></Tip>
              )}
              {rfpId && (
                <Tip describes text={"Answers on this RFP that state this fact"}><TableHead hide="2xl" className="w-[160px]">
                  Used in
                </TableHead></Tip>
              )}
          </TableRow>
        </TableHeader>
        <TableBody>
            {shown.length === 0 && (
              <TableEmpty colSpan={4 + (owners ? 1 : 0) + (rfpId ? 1 : 0)}>
                  {usedHere && !p.proof && !q ? (
                    "No answer on this RFP cites a registry number yet."
                  ) : (
                    <>
                      Nothing matches.{" "}
                      <button type="button" className={LINK_INLINE} onClick={() => void setP({ proof: null, q: null, used: "all" })}>
                        Clear filters
                      </button>
                    </>
                  )}
              </TableEmpty>
            )}
            {shown.map((r) => {
              const on = r.fact_id === cursor || p.ev === `fact:${r.fact_id}`;
              return (
                <TableRow key={r.fact_id} data-row={r.fact_id} selected={on} onOpen={() => openFact(r.fact_id)}>
                  <TableRowHead top stack="lead" className="max-w-0">
                    {/* A long name takes two lines rather than lose its end (on a phone, as many as it needs). */}
                    <span className="line-clamp-2 block max-sm:line-clamp-none" title={r.label}>
                      {r.label}
                    </span>
                    {/* Below 2xl the Value column steps aside, so the number moves under the name; on a phone it wraps whole. */}
                    <span className={cn("hidden truncate tabular-nums @max-2xl:block max-sm:whitespace-normal", r.superseded_by && "text-muted-foreground")} title={r.value_text}>
                      {r.value_text}
                      {unitSuffix(r) && <span className="text-meta text-muted-foreground"> {unitSuffix(r)}</span>}
                    </span>
                    {/* Below 4xl the Source column steps aside too: its word and note stay as a quiet line. */}
                    <span className="hidden items-baseline gap-2 text-meta text-muted-foreground @max-4xl:flex">
                      <span className="min-w-0 truncate" title={r.note || undefined}>
                        {sourceWord(r.source)}
                        {r.note && !r.supersedes && !r.superseded_by ? ` · ${r.note}` : ""}
                      </span>
                      {/* The Value column (and its mark) steps aside below 2xl, so the mark rides on this line. */}
                      {r.library && !r.superseded_by && r.library.disagree > 0 && (
                        <span className="shrink-0 @2xl:hidden">
                          <Disagreeing count={r.library.disagree} answers={r.disagreeing ?? []} label={r.label} />
                        </span>
                      )}
                      {/* D-9: Used in outlasts Source (4xl); it steps aside below 2xl, with the Value column; its marks (the red "4.01 differs") ride on this line. */}
                      {rfpId && r.used.length > 0 && (
                        <span className="shrink-0 @2xl:hidden">
                          <UsedLinks rfpId={rfpId} used={r.used} />
                        </span>
                      )}
                    </span>
                  </TableRowHead>
                  <TableCell top hide="2xl" className={cn("max-w-0 tabular-nums", r.superseded_by && "text-muted-foreground")}>
                    {/* One line: the value (with its unit), then the verdict on library answers as a mark with a link (never stacked in the value). */}
                    <span className="flex items-baseline gap-2">
                      <span className="min-w-0 truncate" title={r.value_text}>
                        {r.value_text}
                        {unitSuffix(r) && <span className="text-meta text-muted-foreground"> {unitSuffix(r)}</span>}
                      </span>
                      {r.library && !r.superseded_by && r.library.disagree > 0 && (
                        <span className="shrink-0 text-meta">
                          <Disagreeing count={r.library.disagree} answers={r.disagreeing ?? []} label={r.label} />
                        </span>
                      )}
                    </span>
                  </TableCell>
                  <TableCell top hide="4xl" className="max-w-0">
                    {sourceWord(r.source)}
                    {r.supersedes || r.superseded_by ? (
                      <span className="block truncate text-meta text-muted-foreground" title={r.supersedes?.value_text ?? r.superseded_by?.value_text}>
                        {r.supersedes ? `Replaces registry ${r.supersedes.value_text}` : `Replaced by ${r.superseded_by!.value_text}`}
                      </span>
                    ) : (
                      r.note && (
                        <span className="block truncate text-meta text-muted-foreground" title={r.note}>
                          {r.note}
                        </span>
                      )
                    )}
                  </TableCell>
                  {/* A norm row's blank keeps its word for a screen reader and takes no line on a phone. */}
                  <TableCell top stack="meta" className="max-sm:has-[[data-slot=table-norm]]:mt-0">
                    <ProofCell row={r} norm={norm} />
                  </TableCell>
                  {owners && <TableCell top hide="3xl" className="max-w-0">{!r.superseded_by && <OwnerCell steward={r.steward} />}</TableCell>}
                  {rfpId && (
                  <TableCell top hide="3xl" className="max-w-0">
                    <UsedLinks rfpId={rfpId} used={r.used} />
                  </TableCell>
                  )}
                </TableRow>
              );
            })}
        </TableBody>
      </Table>
      )}
    </div>
  );
}

function UsedLinks({ rfpId, used }: { rfpId: string; used: FactUse[] }) {
  return (
                    <span className="flex flex-wrap gap-x-2 tabular-nums">
                      {used.map((u) => {
                        const off = USE_WORD[u.verdict];
                        return (
                          <Tip key={u.requirement_id} text={USE_TITLE[u.verdict](u.label)}><TextLink
                            inline
                            href={`/rfps/${rfpId}/drafting?requirement=${u.requirement_id}`}
                            className={u.verdict === "red" || u.verdict === "blocked" ? "text-gov-contradicts decoration-gov-contradicts/40" : u.verdict === "amber" ? "text-gov-unverified decoration-gov-unverified/40" : undefined}
                          >
                            {u.label}
                            {off && <span className="text-meta"> {off}</span>}
                          </TextLink></Tip>
                        );
                      })}
                    </span>
  );
}

function OwnerCell({ steward }: { steward: Stewardship }) {
  const line = checkLine(steward);
  return (
    <>
      <span className={cn("block truncate", !steward.owner && "text-muted-foreground")}>{steward.owner?.name ?? "No owner yet"}</span>
      {/* An unowned fact has nobody to ask yet, so its check date says nothing new. */}
      {steward.owner && <span className={cn("block truncate text-meta", line.due ? "text-foreground" : "text-muted-foreground")}>{line.text}</span>}
    </>
  );
}

/**
 * "2 disagree" opens the answers it counted, each a link to its entry (the old
 * link went to a Library filter built from a different read, which could hold none of them).
 */
function Disagreeing({ count, answers, label }: { count: number; answers: Array<{ id: string; title: string }>; label: string }) {
  const words = `${count.toLocaleString()} disagree`;
  if (!answers.length) return <span className="text-gov-contradicts">{words}</span>;
  return (
    <Popover>
      <PopoverTrigger className="rounded-xs text-gov-contradicts underline decoration-gov-contradicts/40 underline-offset-2 outline-none focus-visible:focus-ring">{words}</PopoverTrigger>
      <PopoverContent align="start" className="w-96">
        <p className="text-table font-semibold">{answers.length === 1 ? "The library answer" : "Library answers"} that disagree with {label}</p>
        <ul className="mt-2 flex flex-col gap-1.5">
          {answers.map((a) => (
            <li key={a.id} className="min-w-0">
              <TextLink href={`/content/${a.id}`} className="line-clamp-2 text-table">
                {a.title}
              </TextLink>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
