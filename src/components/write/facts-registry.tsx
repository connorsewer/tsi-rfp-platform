"use client";

import { instantMs } from "@/lib/time/zone";
import { parseAsString, useQueryStates } from "nuqs";
import { Fragment, useRef, useState } from "react";
import { useKeys } from "@/components/shell/keymap";
import { FindField } from "@/components/tsi/list-toolbar";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { PendingApproval } from "@/components/tsi/pending-approval";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { columnNorm, Table, TableBody, TableCell, TableEmpty, TableFullRow, TableGroupRow, TableHead, TableHeader, TableRow, TableRowHead } from "@/components/ui/table";
import { STATUS_WORDS } from "@/lib/governance/standards";
import type { FactUse, ProofKind } from "@/lib/governance/registry";
import { cycleOptions, FACT_SORT_LABELS, FACT_SORTS, filterFacts, isFactSort, NO_OWNER, ownerOptions, sortFacts, type FactSort, type RegistryRow } from "@/lib/facts/registry-list";
import { cycleLabel, everyWords } from "@/lib/facts/terms";
import { nextCheckWords, noNextCheck, VALID_THROUGH } from "@/lib/facts/next-check";
import { NEEDS_SOURCE, NO_SOURCE } from "@/lib/facts/source";
import { SortMenu } from "@/components/tsi/sort-menu";
import type { KeepingPickers } from "./fact-keeping";
import { useZone } from "@/components/shell/zone";
import type { FactProposal } from "@/lib/facts/proposals";
import type { StewardState, Stewardship } from "@/lib/facts/stewardship";
import { monthDay, monthDayYear } from "@/lib/format/date";
import { ROLE } from "@/lib/design/roles";
import { registryFacts } from "@/lib/facts/registry-facts";
import { FactProposals } from "./fact-proposals";
import { ClosedQuestions, FactQuestions } from "./fact-questions";
import type { ClosedQuestion } from "@/lib/facts/questions";
import type { FactRequestRow } from "@/lib/facts/fact-home";
import { cn } from "@/lib/utils";
import { actorName } from "@/lib/shell/people";
import { Tip } from "@/components/tsi/tip";
import { TextLink, LINK_INLINE } from "@/components/tsi/text-link";
import { factGroups } from "@/lib/facts/fact-groups";
import { FactSectionHeading } from "./fact-section-tools";


export type { RegistryRow };

const CHECK_WORD: Record<StewardState, string> = { due: "Due for a check", unowned: "No expert", current: "Checked" };

/** D-101: when the owner last said it holds, or since when a check is due. */
function checkLine(s: Stewardship): { text: string; due: boolean } {
  if (s.state === "current") return { text: `Checked ${monthDay(s.checked_at!)}`, due: false };
  if (!s.due_at) return { text: "Never checked", due: s.state === "due" };
  const since = instantMs(s.due_at) <= Date.now();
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
export function FactsRegistryView({
  rfpId,
  rows,
  proposals,
  people,
  asks,
  add,
  keeping,
  questions = [],
  closed = [],
  summary = "line",
  mine = [],
  certifications,
  sections = [],
}: {
  rfpId: string | null;
  rows: RegistryRow[];
  proposals: FactProposal[];
  people: Array<{ person_id: string; name: string }>;
  asks?: React.ReactNode;
  /** D-303: Library › Facts's "Add a fact", a super admin's, at the toolbar's end. */
  add?: React.ReactNode;
  /**
   * D-534: Library › Facts's keeping columns (owner, last checked, next check with its cycle), its owner and cycle
   * filters and its sort (its Download CSV is in the page's More menu). `canEdit`: anyone who edits changes the owner, the day and the cycle in place (D-536).
   */
  keeping?: { canEdit: boolean; pickers: KeepingPickers };
  /** "none" when the page's title row already says the count line. */
  summary?: "line" | "none";
  /** D-513: Library › Facts's questions from sent bids, each for a department, and the departments the person is in. */
  questions?: FactRequestRow[];
  mine?: string[];
  /** D-513: questions closed as "Not a fact we keep", each with Undo. */
  closed?: ClosedQuestion[];
  /**
   * D-553: Library › Facts groups its certification facts first, under "Certifications"; `foot` goes under
   * its sets (deleted ones, with Put back). D-602: one set per company that keeps its own, TSI U.S. first.
   * Each set has its "Add a certification" at its heading and a line naming what it does not have yet.
   * TSI U.S.'s rows are this table's rows; another set brings its own.
   */
  certifications?: { foot?: React.ReactNode; sets: CertificationSetView[] };
  /** D-637: Library › Facts's sections, in order, each drawn as a heading with its facts, between Certifications and Other facts. */
  sections?: ReadonlyArray<{ section_id: string; name: string; fact_ids: readonly string[] }>;
}) {
  const [p, setP] = useQueryStates({ proof: parseAsString, check: parseAsString, owner: parseAsString, cycle: parseAsString, sort: parseAsString, q: parseAsString, used: parseAsString, view: parseAsString, ev: parseAsString }, { history: "replace" });
  const proposed = p.view === "proposed";
  const asking = p.view === "questions" && questions.length > 0;
  const closing = p.view === "closed" && closed.length > 0;
  // Either list of questions hides the facts' own filters, sort and CSV.
  const onQuestions = asking || closing;
  const [cursor, setCursor] = useState<string | null>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const zone = useZone();

  const q = (p.q ?? "").toLowerCase().trim();
  // Inside an RFP the tab opens on the facts this RFP uses; "all" shows the whole registry.
  // D-101: a check filter asks about the whole registry, not only this RFP's facts.
  const usedHere = !!rfpId && p.used !== "all" && !p.check && rows.some((r) => r.used.length > 0);
  // D-534: the owner, cycle and sort are Library › Facts's; More › Download CSV reads the same params through the same helpers.
  const sort: FactSort = keeping && isFactSort(p.sort) ? p.sort : "fact";
  const list = { proof: p.proof, check: p.check, owner: keeping ? p.owner : null, cycle: keeping ? p.cycle : null, q: p.q };
  const sorted = sortFacts(
    filterFacts(rows, list).filter((r) => !usedHere || r.used.length > 0),
    sort,
  );
  // D-553: on Library › Facts the certification facts lead, one set after another (D-602), in the sort asked for.
  // D-637: then each section the team made, then the rest under Other facts.
  const groups = certifications ? factGroups(sorted, sections) : null;
  const sets = (certifications?.sets ?? []).map((s) => ({ ...s, rows: s.key === US_SET ? groups!.certifications : sortFacts(filterFacts(s.rows, list), sort) }));
  // A filter or a find hides a section with no fact it leaves; with none on, an empty section shows, so a person can fill it.
  const narrowed = !!(p.proof || p.check || p.owner || p.cycle || q);
  const shownSections = (groups?.sections ?? []).filter((s) => s.rows.length > 0 || !narrowed);
  const others = groups ? groups.others : sorted;
  const shown = [...sets.flatMap((s) => s.rows), ...shownSections.flatMap((s) => s.rows), ...others];
  const grouped = !!certifications;
  const owners = keeping ? ownerOptions(rows) : [];
  const cycles = keeping ? cycleOptions(rows) : [];
  const checkCount = (k: StewardState) => rows.filter((r) => r.steward.state === k).length;
  const checks = (["due", "unowned", "current"] as StewardState[]).filter((k) => checkCount(k) > 0);
  const count = (k: ProofKind) => rows.filter((r) => r.proof.kind === k).length;
  const usedCount = rows.filter((r) => r.used.length > 0).length;
  const proofs = (Object.keys(PROOF_WORD) as ProofKind[]).filter((k) => count(k) > 0);
  // D-579: offered after the proof kinds, and only while some fact needs a source.
  const proofChoices = [...proofs, ...(rows.some((r) => r.no_source) || p.proof === NEEDS_SOURCE ? [NEEDS_SOURCE] : [])];
  const most = [...proofs].sort((a, b) => count(b) - count(a))[0];
  const norm = most === "verified" || most === "external_safe" ? most : null;
  // The norm line names the marks a row can show instead ("unless the row says Needs verification").
  const otherProofs = new Intl.ListFormat("en", { type: "disjunction" }).format(proofs.filter((k) => k !== norm).map((k) => PROOF_WORD[k]));
  // L-34 (tables.md › Picker cells): a keeping column whose rows all hold one value is not drawn; the line over the
  // rows says the value once, and the fact's panel keeps the same acts. Once any row differs, the column comes back.
  // Read from every fact, not only the shown ones, so a filter or a find does not make a column come and go as the list narrows.
  const same = keepingNorms(rows);
  // Connor 14 Oct: an Owner column with nobody in it is not drawn; the count line already says how many have no owner.
  // On Library › Facts the expert is a picker anyone signed in can set, so it is drawn while the facts have different experts (D-534, D-554, L-34).
  const ownerColumn = keeping ? !same.owner : rows.some((r) => r.steward.owner);
  const checkedColumn = !!keeping && !same.checked;
  const nextColumn = !!keeping && !same.next;
  const keepingSay = keeping ? keepingLine(rows, same, zone) : null;
  const proofSay = norm ? (otherProofs ? `Proof is ${PROOF_WORD[norm]} unless the row says ${otherProofs}` : `Proof is ${PROOF_WORD[norm]}`) : null;
  // L-34: the keeping sentences end in full stops, so they follow the Proof norm as sentences, not after a separator.
  const norms = [
    ...(norm ? [{ column: "Proof", usual: PROOF_WORD[norm], say: keepingSay ? `${proofSay}. ${keepingSay}` : proofSay && otherProofs ? proofSay : undefined }] : []),
    ...(keepingSay && !norm ? [{ column: "Keeping", usual: keepingSay, say: keepingSay }] : []),
  ];
  const ownerName = (id: string) => owners.find((o) => o.id === id)?.name ?? (id === NO_OWNER ? "Not set" : (people.find((x) => x.person_id === id)?.name ?? id));

  const cols = 4 + (ownerColumn ? 1 : 0) + (checkedColumn ? 1 : 0) + (nextColumn ? 1 : 0) + (rfpId ? 1 : 0);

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
          {!onQuestions && (proofChoices.length > 1 || p.proof) && <FacetMenu name="Proof" value={p.proof} options={proofChoices} onChange={(v) => void setP({ proof: v, view: null })} labelFor={(k) => (k === NEEDS_SOURCE ? "Needs a source" : (PROOF_WORD[k as ProofKind] ?? k))} />}
          {!onQuestions && (checks.length > 1 || p.check) && <FacetMenu name="Check" value={p.check} options={checks} onChange={(v) => void setP({ check: v, view: null })} labelFor={(k) => CHECK_WORD[k as StewardState] ?? k} />}
          {!onQuestions && keeping && (owners.length > 1 || p.owner) && <FacetMenu name="Expert" value={p.owner} options={owners.map((o) => o.id)} onChange={(v) => void setP({ owner: v, view: null })} labelFor={ownerName} anyLabel="All experts" count={(v) => filterFacts(rows, { ...list, owner: v }).length} />}
          {!onQuestions && keeping && (cycles.length > 1 || p.cycle) && <FacetMenu name="Cycle" value={p.cycle} options={cycles} onChange={(v) => void setP({ cycle: v, view: null })} labelFor={cycleLabel} count={(v) => filterFacts(rows, { ...list, cycle: v }).length} />}
          {/* Rule 16: the used-here and proposed toggles are items of one facet menu, not bordered buttons. */}
          {(rfpId || proposals.length > 0 || proposed || questions.length > 0 || closed.length > 0) && (
            <FacetMenu
              name="Show"
              value={asking ? "questions" : closing ? "closed" : proposed ? "proposed" : usedHere ? "used" : null}
              options={[...(rfpId ? ["used"] : []), ...(proposals.length > 0 || proposed ? ["proposed"] : []), ...(questions.length > 0 ? ["questions"] : []), ...(closed.length > 0 ? ["closed"] : [])]}
              anyLabel="Every fact"
              tip="Facts this RFP uses, or every fact · U"
              onChange={(v) => void setP(v === "proposed" || v === "questions" || v === "closed" ? { view: v } : { view: null, used: v === "used" ? null : "all" })}
              labelFor={(k) => (k === "used" ? `Used in this RFP · ${usedCount}` : k === "questions" ? `Questions from sent bids · ${questions.length}` : k === "closed" ? `Not a fact we keep · ${closed.length}` : `Proposed from the library · ${proposals.length}`)}
            />
          )}
          <FindField ref={findRef} value={p.q ?? ""} onChange={(q) => void setP({ q })} label="Find a fact" />
          {keeping && !proposed && !onQuestions && (
            <div className="ml-auto flex items-center gap-2">
              <SortMenu value={sort} options={FACT_SORTS} labelFor={(v) => FACT_SORT_LABELS[v]} onChange={(v) => void setP({ sort: v === "fact" ? null : v })} />
              {add}
            </div>
          )}
          {add && !(keeping && !proposed && !onQuestions) && <div className="ml-auto">{add}</div>}
        </div>
        {asks}
      </div>
      {asking ? (
        <FactQuestions questions={questions} canAnswer={!!keeping?.canEdit} mine={mine} find={p.q ?? ""} />
      ) : closing ? (
        <ClosedQuestions closed={closed} canAnswer={!!keeping?.canEdit} find={p.q ?? ""} />
      ) : proposed ? (
        <FactProposals proposals={proposals} people={people} />
      ) : (
      // On a phone each fact is a phone row (D-286): the fact, its value and source under it, and a Proof mark only on a row
      // that differs from the norm, which the caption over the rows says once.
      <Table scroll="pane" fixed stack inset="page" frameClassName="border-t border-border" aria-label="Facts registry" norms={norms.length ? norms : undefined}>
        <TableHeader sticky>
          <TableRow>
              {/* Wide enough for the longest name on one line; the cap keeps a long one to two lines. */}
              <TableHead className={cn(keeping ? "w-[15rem]" : "w-[18rem]", "@max-2xl:w-auto")}>
                Fact
              </TableHead>
              {/* The column a person scans by gets the rest of the width; Proof is a narrow fixed one. */}
              <TableHead hide="2xl" className="w-auto">
                Value
              </TableHead>
              {/* D-534: on Library › Facts the keeping columns take Source's room below 80rem; its word and note stay under the name. */}
              <TableHead hide={keeping ? "7xl" : "4xl"} className="w-[28%]">
                Source
              </TableHead>
              {/* The verdict is the last thing a narrow pane drops. As wide as its longest chip, "Needs verification", and no wider:
                  most rows leave it blank (the norm line over the rows says why). */}
              <TableHead contentWidth className="w-[9.5rem]" norm={norm ? PROOF_WORD[norm] : undefined}>
                Proof
              </TableHead>
              {keeping ? (
                <>
                  {ownerColumn && (
                    <Tip describes text={"Who gives the value and signs it off"}><TableHead data-picker hide="3xl" className="w-[9.5rem]">
                      Expert
                    </TableHead></Tip>
                  )}
                  {checkedColumn && (
                    <Tip describes text={"The day someone last said the value is still correct"}><TableHead data-picker={keeping.canEdit || undefined} hide="4xl" className="w-[8.5rem]">
                      Last checked
                    </TableHead></Tip>
                  )}
                  {nextColumn && (
                    <Tip describes text={"When the next check falls due, and how often the fact is checked"}><TableHead data-picker hide="2xl" className="w-[12.5rem]">
                      Next check
                    </TableHead></Tip>
                  )}
                </>
              ) : (
                ownerColumn && (
                  <Tip describes text={"Who keeps the fact true, and when they last said it holds"}><TableHead hide="3xl" className="w-[200px]">
                    Expert
                  </TableHead></Tip>
                )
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
              <TableEmpty colSpan={cols}>
                  {usedHere && !p.proof && !q ? (
                    "No answer on this RFP cites a registry number yet."
                  ) : (
                    <>
                      Nothing matches.{" "}
                      <button type="button" className={LINK_INLINE} onClick={() => void setP({ proof: null, check: null, owner: null, cycle: null, q: null, used: "all" })}>
                        Clear filters
                      </button>
                    </>
                  )}
              </TableEmpty>
            )}
            {grouped && (
              <>
                <TableGroupRow colSpan={cols}>Certifications</TableGroupRow>
                {sets.map((s) => (
                  <Fragment key={s.key}>
                    <CertificationSetHeading cols={cols} name={s.name} add={s.add} empty={!s.rows.length} />
                    {s.rows.map((r) => row(r, `${s.key}:${r.fact_id}`))}
                    {s.missing && <TableFullRow colSpan={cols}><span className="block text-meta text-pretty text-muted-foreground">{s.missing}</span></TableFullRow>}
                  </Fragment>
                ))}
                {certifications?.foot && <TableFullRow colSpan={cols}>{certifications.foot}</TableFullRow>}
                {shownSections.map((s) => (
                  <Fragment key={s.section_id}>
                    <FactSectionHeading cols={cols} section={s} sections={sections} facts={rows} canEdit={!!keeping?.canEdit} />
                    {s.rows.map((r) => row(r, `section:${r.fact_id}`))}
                  </Fragment>
                ))}
                {others.length > 0 && <TableGroupRow colSpan={cols}>Other facts</TableGroupRow>}
              </>
            )}
            {others.map((r) => row(r, r.fact_id))}
        </TableBody>
      </Table>
      )}
    </div>
  );

  /** One fact's row; a row of a company's set (D-602) shows that company's position and who set it. */
  function row(r: RegistryRow, key: string) {
              const on = r.fact_id === cursor || p.ev === `fact:${r.fact_id}`;
              return (
                <Fragment key={key}>
                <TableRow data-row={r.fact_id} selected={on} onOpen={() => openFact(r.fact_id)}>
                  <TableRowHead top stack="lead" className="max-w-0">
                    {/* A long name takes two lines rather than lose its end (on a phone, as many as it needs). */}
                    <span className="line-clamp-2 block max-sm:line-clamp-none" title={r.label}>
                      {r.label}
                      {/* D-553, Design MUST 2: where the Value column steps aside, a certification's status rides on its name's line. */}
                      {r.certification && <span className="hidden font-medium @max-2xl:inline"> · {STATUS_WORDS[r.certification.status]}</span>}
                    </span>
                    {/* Below 2xl the Value column steps aside, so the number moves under the name; on a phone it wraps whole. */}
                    {r.certification ? (
                      r.certification.extras && (
                        <span className="hidden truncate text-meta text-muted-foreground @max-2xl:block max-sm:whitespace-normal" title={r.value_text}>
                          {r.certification.extras}
                        </span>
                      )
                    ) : (
                      <span className="hidden truncate tabular-nums @max-2xl:block max-sm:whitespace-normal" title={r.value_text}>
                        {r.value_text}
                        {unitSuffix(r) && <span className="text-meta text-muted-foreground"> {unitSuffix(r)}</span>}
                      </span>
                    )}
                    {keeping && (
                      <PhoneKeeping
                        steward={r.steward}
                        owner={!same.owner}
                        next={!same.next}
                      />
                    )}
                    {/* Below 4xl the Source column steps aside too: its word and note stay as a quiet line. */}
                    {/* D-553, Design MUST 1: a certification shows nothing here; its source and note are in its panel. Only its mark rides on this line. */}
                    {/* D-602, Design SHOULD 4: a company's position keeps who set it and its source on the row at any width. */}
                    {r.set && (
                      <span className={cn("hidden text-meta text-muted-foreground", keeping ? "@max-7xl:block" : "@max-4xl:block")}>
                        <SetBy position={r.set.position} />
                      </span>
                    )}
                    {(!r.certification || (r.library && r.library.disagree > 0)) && (
                    <span className={cn("hidden items-baseline gap-2 text-meta text-muted-foreground", keeping ? "@max-7xl:flex" : "@max-4xl:flex", r.certification && "@2xl:hidden")}>
                      {!r.certification && (
                        <span className="min-w-0 truncate" title={r.note || undefined}>
                          {r.no_source ? NO_SOURCE : sourceWord(r.source)}
                          {r.note && !r.supersedes ? ` · ${r.note}` : ""}
                        </span>
                      )}
                      {/* The Value column (and its mark) steps aside below 2xl, so the mark rides on this line. */}
                      {r.library && r.library.disagree > 0 && (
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
                    )}
                  </TableRowHead>
                  <TableCell top hide="2xl" className="max-w-0 tabular-nums">
                    {/* One line: the value (with its unit), then the verdict on library answers as a mark with a link (never stacked in the value). */}
                    {/* D-553, Design MUST 2: a certification's mark takes its own line, so it never splits the status. */}
                    <span className={cn("flex gap-2", r.certification ? "flex-col items-start gap-0.5" : "items-baseline")}>
                      {r.certification ? (
                        // D-553, Design MUST 1: the status word once, then only what it does not say.
                        <span className={cn("min-w-0", keeping ? "line-clamp-2" : "truncate")} title={r.value_text}>
                          <span className="font-medium">{STATUS_WORDS[r.certification.status]}</span>
                          {r.certification.extras && <span className="text-meta text-muted-foreground"> {r.certification.extras}</span>}
                        </span>
                      ) : (
                        <span className={cn("min-w-0", keeping ? "line-clamp-2" : "truncate")} title={r.value_text}>
                          {r.value_text}
                          {unitSuffix(r) && <span className="text-meta text-muted-foreground"> {unitSuffix(r)}</span>}
                        </span>
                      )}
                      {r.library && r.library.disagree > 0 && (
                        <span className="shrink-0 text-meta">
                          <Disagreeing count={r.library.disagree} answers={r.disagreeing ?? []} label={r.label} />
                        </span>
                      )}
                    </span>
                  </TableCell>
                  <TableCell top hide={keeping ? "7xl" : "4xl"} className="max-w-0">
                    {/* D-579: a value set with nothing said on where it comes from; quiet, since it is a record, not a fault. */}
                    {r.set ? <SetBy position={r.set.position} /> : r.no_source ? <span className="text-muted-foreground">{NO_SOURCE}</span> : sourceWord(r.source)}
                    {r.certification ? null : r.supersedes ? (
                      <span className="block truncate text-meta text-muted-foreground" title={r.supersedes.value_text}>
                        Replaces registry {r.supersedes.value_text}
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
                  {keeping ? (
                    <>
                      {ownerColumn && <TableCell top hide="3xl" className="max-w-0"><keeping.pickers.OwnerPick factId={r.fact_id} label={r.label} steward={r.steward} people={people} /></TableCell>}
                      {checkedColumn && <TableCell top hide="4xl" className="max-w-0"><keeping.pickers.CheckedPick factId={r.fact_id} label={r.label} steward={r.steward} canEdit={keeping.canEdit} /></TableCell>}
                      {/* L-34: a date never wraps. The cycle takes its own line under the date, as the fact's source does under its
                          name, so the cell never cuts either one. */}
                      {nextColumn && (
                        <TableCell top hide="2xl" className="max-w-0">
                          {/* D-576: on Never the cycle picker alone says it, so "Never" is not said twice. */}
                          {!noNextCheck(r.steward) && <NextCheck steward={r.steward} />}
                          {/* D-640: a valid-through day is the next check, so no cycle is offered under it; the fact's panel changes the day. */}
                          <span className="block min-w-0 text-meta text-muted-foreground">
                            {r.steward.valid_through ? VALID_THROUGH : <keeping.pickers.CyclePick factId={r.fact_id} label={r.label} steward={r.steward} />}
                          </span>
                        </TableCell>
                      )}
                    </>
                  ) : (
                    ownerColumn && <TableCell top hide="3xl" className="max-w-0"><OwnerCell steward={r.steward} /></TableCell>
                  )}
                  {rfpId && (
                  <TableCell top hide="3xl" className="max-w-0">
                    <UsedLinks rfpId={rfpId} used={r.used} />
                  </TableCell>
                  )}
                </TableRow>
                </Fragment>
              );
  }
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

/**
 * L-34 (tables.md › Picker cells): which keeping columns hold one value on every row. Each is compared the way its cell
 * draws it: the owner, the day last checked, and the next check with its cycle.
 */
export function keepingNorms(rows: RegistryRow[]) {
  const drop = (values: readonly (string | number | null)[]) => columnNorm(values, { quietWhenUsual: false }).drop;
  return {
    owner: drop(rows.map((r) => r.steward.owner?.person_id ?? null)),
    checked: drop(rows.map((r) => r.steward.checked_at ?? null)),
    next: drop(rows.map((r) => `${r.steward.due_at ?? ""}|${r.steward.state === "due"}|${r.steward.review_every_days}|${r.steward.valid_through ?? ""}`)),
  };
}

/**
 * The line over the rows for the keeping columns that are not drawn: each value said once, in plain words. A column is
 * dropped only when every row holds the same value (never "the same except the empty ones"), so each sentence is true
 * of every fact. The check and cycle sentences stay in their shortest form: with their columns not drawn, this line is
 * the only place on the page that says them.
 */
export function keepingLine(rows: RegistryRow[], same: ReturnType<typeof keepingNorms>, zone: string): string | null {
  const first = rows[0]?.steward;
  if (!first) return null;
  const parts: string[] = [];
  if (same.owner) parts.push(first.owner ? `Every fact has ${first.owner.name} as expert.` : "No fact has an expert yet.");
  if (same.checked) parts.push(first.checked_at ? `Every fact was last checked on ${monthDayYear(first.checked_at, zone)}.` : "No fact is checked yet.");
  if (same.next) {
    const every = everyWords(first.review_every_days).toLowerCase();
    // D-576: Never reads as its own sentence, not "checked never".
    parts.push(
      noNextCheck(first)
        ? "No fact is checked again by date."
        : first.valid_through && first.due_at
          ? `Every fact is valid through ${monthDayYear(first.due_at, zone)}, and is checked then.`
          : first.due_at
            ? `Each fact is checked ${every}, next on ${monthDayYear(first.due_at, zone)}.`
            : `Each fact is checked ${every}.`,
    );
  }
  return parts.length ? parts.join(" ") : null;
}

function OwnerCell({ steward }: { steward: Stewardship }) {
  const line = checkLine(steward);
  return (
    <>
      <span className={cn("block truncate", !steward.owner && "text-muted-foreground")}>{steward.owner?.name ?? "Not set"}</span>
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

/** D-534. When the next check falls due: from the last check and the cycle. A check that is due reads in full colour, and says so. */
export function NextCheck({ steward }: { steward: Stewardship }) {
  const zone = useZone();
  const words = nextWords(steward, zone);
  return <span className={cn("block truncate tabular-nums", steward.state === "due" ? "font-semibold" : words === "—" ? "text-tertiary" : "text-muted-foreground")}>{words}</span>;
}

const nextWords = (s: Stewardship, zone: string) => nextCheckWords(s, zone);

/**
 * On a phone the keeping columns drop: who keeps the fact and its next check ride in one line under its name; the fact's
 * panel has the rest. L-34: a part the line over the rows already says (the same on every row) is left out; once the
 * facts differ, every row says its own expert and next check.
 */
function PhoneKeeping({ steward, owner, next: showNext }: { steward: Stewardship; owner: boolean; next: boolean }) {
  const zone = useZone();
  const words = nextWords(steward, zone);
  const parts = [
    owner ? <span key="owner">{steward.owner ? `Expert: ${steward.owner.name}` : "Expert not set"}</span> : null,
    showNext && words !== "—" ? (
      <span key="next" className={cn(steward.state === "due" && "font-semibold text-foreground")}>
        {words === "Due now" ? "Check due now" : words === "Never" ? "No next check" : words.startsWith("Due") ? `Check ${words.toLowerCase()}` : `Next check ${words}`}
      </span>
    ) : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  return <span className="mt-0.5 hidden text-meta text-muted-foreground max-sm:block">{parts.flatMap((p, i) => (i ? [" · ", p] : [p]))}</span>;
}

/** D-602: who set a company's position and when, then where it comes from: "Set by <name>, Dec 4 · from the 2026 audit letter". */
function SetBy({ position }: { position: { set_by: string; set_at: string; source: string | null } }) {
  const zone = useZone();
  return (
    <span className="block min-w-0 text-pretty">
      Set by {actorName(position.set_by)}, {monthDay(position.set_at, zone)}
      {position.source && <span className="text-muted-foreground"> · from {position.source}</span>}
    </span>
  );
}

/** D-602: the key of TSI's own (U.S.) set, whose rows are the table's own certification rows. */
export const US_SET = "TSI";

export interface CertificationSetView {
  key: string;
  /** "TSI U.S.", "TSI Canada". */
  name: string;
  add?: React.ReactNode;
  /** A company's set brings its rows; TSI U.S.'s are the table's own. */
  rows: RegistryRow[];
  /** What the set does not have yet, and what a bid that names one gets. */
  missing: string | null;
}

/** D-553, D-602, D-618: a set's heading, "No certifications yet" while empty, and its "Add a certification" under the name. */
function CertificationSetHeading({ cols, name, add, empty }: { cols: number; name: string; add?: React.ReactNode; empty: boolean }) {
  return (
    <TableFullRow colSpan={cols}>
      <span className="flex flex-col items-start gap-1 text-table">
        <span className="flex flex-wrap items-baseline gap-x-3">
          {/* Design SHOULD 2: the set reads as a heading, as "Certifications" does, not as a fact. */}
          <span className="font-semibold text-foreground">{name}</span>
          {empty && <span className="text-muted-foreground">No certifications yet</span>}
        </span>
        {add && <span className="font-normal">{add}</span>}
      </span>
    </TableFullRow>
  );
}
