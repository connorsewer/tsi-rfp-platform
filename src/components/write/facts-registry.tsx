"use client";

import { Search } from "lucide-react";
import Link from "next/link";
import { parseAsString, useQueryStates } from "nuqs";
import { useEffect, useRef, useState } from "react";
import { typingIn } from "@/components/library/keys";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { PendingApproval } from "@/components/tsi/pending-approval";
import type { FactUse, Proof, ProofKind, RegistryViewRow } from "@/lib/governance/registry";
import type { FactLinkCount } from "@/lib/library/fact-links";
import { cn } from "@/lib/utils";

const TH = "sticky top-0 z-10 h-row-head border-b border-border bg-surface-subtle px-(--cell-px) text-left text-meta font-normal whitespace-nowrap text-muted-foreground";
const TD = "border-b border-border px-(--cell-px) py-1.5 align-top";

/** `library`: D-085, the library answers that state the fact, and how many of them disagree. */
export type RegistryRow = RegistryViewRow & { proof: Proof; used: FactUse[]; library?: FactLinkCount };

const PROOF_WORD: Record<ProofKind, string> = {
  verified: "Verified",
  external_safe: "External-safe",
  needs_verification: "Needs verification",
  pending: "Pending sign-off",
  other: "Other",
};

/** "registry" -> "Registry"; "D1 overlay, pending sign-off" -> "D1 overlay". The proof column says the rest. */
const sourceWord = (s: string) => {
  const head = s.split(",")[0].trim();
  return head[0].toUpperCase() + head.slice(1);
};

/** RF-38: what the number check found in an answer that states the fact, said beside its link. A match says nothing. */
const USE_WORD: Record<FactUse["verdict"], string> = { green: "", amber: "unconfirmed", red: "differs", blocked: "blocked" };
const USE_TITLE: Record<FactUse["verdict"], (label: string) => string> = {
  green: (l) => `Answer ${l} states this fact and matches it`,
  amber: (l) => `Answer ${l} states this fact, but the number check couldn't confirm it`,
  red: (l) => `Answer ${l} states a figure that differs from this fact. Open it to fix the answer`,
  blocked: (l) => `Answer ${l} states a figure the registry blocks. Open it to fix the answer`,
};

function ProofCell({ row }: { row: RegistryRow }) {
  const { proof } = row;
  if (proof.kind === "pending")
    return <PendingApproval approver={proof.approver} href={`?ev=fact:${row.fact_id}`} title="The overlay stands in for the registry row until this person signs off. Sign-off happens outside the app." />;
  const family = proof.kind === "verified" || proof.kind === "external_safe" ? "supports" : proof.kind === "needs_verification" ? "unverified" : "neutral";
  return <GovernanceChip family={family} label={proof.label} />;
}

/**
 * docs/ui/pages/write-registry.md (WO-UI-25). The only numbers an answer may reuse, with
 * source and proof, so a writer can see why a number check came back amber or red.
 * Read-only: the registry is rebuilt from the KB, and sign-off happens outside the app.
 */
export function FactsRegistryView({ rfpId, rows }: { rfpId: string; rows: RegistryRow[] }) {
  const [p, setP] = useQueryStates({ proof: parseAsString, q: parseAsString, used: parseAsString, ev: parseAsString }, { history: "replace" });
  const [cursor, setCursor] = useState<string | null>(null);
  const findRef = useRef<HTMLInputElement>(null);

  const q = (p.q ?? "").toLowerCase().trim();
  // Audit W-16: inside an RFP the tab opens on the facts this RFP uses; "all" shows the whole registry.
  const usedHere = p.used !== "all" && rows.some((r) => r.used.length > 0);
  const shown = rows.filter((r) => (!p.proof || r.proof.kind === p.proof) && (!usedHere || r.used.length > 0) && (!q || r.label.toLowerCase().includes(q) || r.value_text.toLowerCase().includes(q)));
  const count = (k: ProofKind) => rows.filter((r) => r.proof.kind === k).length;
  const usedCount = rows.filter((r) => r.used.length > 0).length;
  const proofs = (Object.keys(PROOF_WORD) as ProofKind[]).filter((k) => count(k) > 0);

  const openFact = (id: string) => {
    setCursor(id);
    void setP({ ev: `fact:${id}` });
  };

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typingIn(e.target)) return;
      const k = e.key.toLowerCase();
      const ids = shown.map((r) => r.fact_id);
      const at = cursor ? ids.indexOf(cursor) : -1;
      if (k === "j" || k === "k") {
        e.preventDefault();
        const next = ids[Math.min(ids.length - 1, Math.max(0, at + (k === "j" ? 1 : -1)))];
        if (next) {
          setCursor(next);
          document.querySelector(`[data-row="${next}"]`)?.scrollIntoView({ block: "nearest" });
        }
      } else if (k === "enter" && cursor && !(e.target as HTMLElement | null)?.closest?.("button,a,input")) {
        e.preventDefault();
        openFact(cursor);
      } else if (k === "u") {
        e.preventDefault();
        void setP({ used: usedHere ? "all" : null });
      } else if (e.key === "/") {
        e.preventDefault();
        findRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (rows.length === 0) {
    return <p className="px-6 py-8 text-table text-muted-foreground">The registry is empty. Rebuild it from the KB with the import script in the README.</p>;
  }

  const facts = [
    `${rows.length} facts`,
    `${count("verified")} verified`,
    count("needs_verification") && `${count("needs_verification")} need verification`,
    count("pending") && `${count("pending")} pending sign-off`,
    count("external_safe") && `${count("external_safe")} external-safe`,
  ].filter(Boolean);

  return (
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-2 px-6 pt-4 pb-3">
        <p className="text-table text-muted-foreground" title="The only place a reusable number comes from. A number that isn't here comes back amber: not wrong, not verified.">
          {facts.join(" · ")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <FacetMenu name="Proof" value={p.proof} options={proofs} onChange={(v) => void setP({ proof: v })} labelFor={(k) => PROOF_WORD[k as ProofKind] ?? k} />
          <label className="relative">
            <span className="sr-only">Find a fact</span>
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              ref={findRef}
              value={p.q ?? ""}
              onChange={(e) => void setP({ q: e.target.value || null })}
              placeholder="Find"
              className="h-7 w-48 rounded-sm border border-border-strong bg-surface pr-2 pl-7 text-table outline-none placeholder:text-tertiary focus-visible:focus-ring focus-visible:outline-offset-0"
            />
          </label>
          <button
            type="button"
            aria-pressed={usedHere}
            aria-keyshortcuts="U"
            title="Used in this RFP (U)"
            onClick={() => void setP({ used: usedHere ? "all" : null })}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-sm border px-2.5 text-table outline-none transition-colors duration-(--dur-1) ease-out-ui focus-visible:focus-ring",
              usedHere ? "border-activity bg-surface-selected font-medium" : "border-border-strong bg-surface text-muted-foreground hover:text-foreground",
            )}
          >
            Used in this RFP <span className="text-muted-foreground tabular-nums">{usedCount}</span>
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto border-t border-border">
        <table className="w-full min-w-[1080px] table-fixed border-separate border-spacing-0 text-table" aria-label="Facts registry">
          <thead>
            <tr>
              <th scope="col" className={cn(TH, "w-[220px] pl-6")}>
                Fact
              </th>
              <th scope="col" className={cn(TH, "w-[180px]")}>
                Value
              </th>
              <th scope="col" className={cn(TH, "w-auto")}>
                Source
              </th>
              <th scope="col" className={cn(TH, "w-[180px]")}>
                Proof
              </th>
              <th scope="col" className={cn(TH, "w-[200px]")}>
                Supersedes
              </th>
              <th scope="col" className={cn(TH, "w-[160px] pr-6")} title="Answers on this RFP that state this fact">
                Used in
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td colSpan={6} className="px-6 py-6 text-muted-foreground">
                  {usedHere && !p.proof && !q ? (
                    "No answer on this RFP cites a registry number yet."
                  ) : (
                    <>
                      Nothing matches.{" "}
                      <button type="button" className="rounded-xs text-link underline decoration-link/40 underline-offset-2 outline-none hover:decoration-link focus-visible:focus-ring" onClick={() => void setP({ proof: null, q: null, used: "all" })}>
                        Clear filters
                      </button>
                    </>
                  )}
                </td>
              </tr>
            )}
            {shown.map((r) => {
              const on = r.fact_id === cursor || p.ev === `fact:${r.fact_id}`;
              return (
                <tr
                  key={r.fact_id}
                  data-row={r.fact_id}
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest("a,button,input")) return;
                    openFact(r.fact_id);
                  }}
                  className={cn("cursor-pointer hover:bg-surface-hover", on && "row-selected hover:bg-surface-selected")}
                >
                  <th scope="row" className={cn(TD, "max-w-0 pl-6 text-left font-semibold")}>
                    <span className="block truncate" title={r.label}>
                      {r.label}
                    </span>
                    {r.unit && <span className="block truncate text-meta font-normal text-muted-foreground">{r.unit}</span>}
                  </th>
                  <td className={cn(TD, "max-w-0 tabular-nums", r.superseded_by && "text-muted-foreground")}>
                    <span className="block truncate" title={r.value_text}>
                      {r.value_text}
                    </span>
                    {r.library && !r.superseded_by && (
                      <span className="block truncate text-meta text-muted-foreground" title="Library answers that state this fact, read by the facts check">
                        In {r.library.answers.toLocaleString()} library {r.library.answers === 1 ? "answer" : "answers"}
                        {r.library.disagree > 0 && (
                          <>
                            {" · "}
                            <Link href="/content?cleanup=facts" className="rounded-xs text-gov-contradicts underline decoration-gov-contradicts/40 underline-offset-2 outline-none focus-visible:focus-ring">
                              {r.library.disagree.toLocaleString()} disagree
                            </Link>
                          </>
                        )}
                      </span>
                    )}
                  </td>
                  <td className={cn(TD, "max-w-0")}>
                    {sourceWord(r.source)}
                    {r.note && (
                      <span className="block truncate text-meta text-muted-foreground" title={r.note}>
                        {r.note}
                      </span>
                    )}
                  </td>
                  <td className={TD}>
                    <ProofCell row={r} />
                  </td>
                  <td className={cn(TD, "max-w-0 text-muted-foreground")}>
                    {(r.supersedes || r.superseded_by) && (
                      <span className="line-clamp-2" title={r.supersedes?.value_text ?? r.superseded_by?.value_text}>
                        {r.supersedes ? `Replaces registry ${r.supersedes.value_text}` : `Replaced by ${r.superseded_by!.value_text}`}
                      </span>
                    )}
                  </td>
                  <td className={cn(TD, "max-w-0 pr-6")}>
                    <span className="flex flex-wrap gap-x-2 tabular-nums">
                      {r.used.map((u) => {
                        const off = USE_WORD[u.verdict];
                        return (
                          <Link
                            key={u.requirement_id}
                            href={`/rfps/${rfpId}/drafting?requirement=${u.requirement_id}`}
                            title={USE_TITLE[u.verdict](u.label)}
                            className={cn("rounded-xs underline underline-offset-2 outline-none focus-visible:focus-ring", u.verdict === "red" || u.verdict === "blocked" ? "text-gov-contradicts decoration-gov-contradicts/40" : u.verdict === "amber" ? "text-gov-unverified decoration-gov-unverified/40" : "text-link decoration-link/40")}
                          >
                            {u.label}
                            {off && <span className="text-meta"> {off}</span>}
                          </Link>
                        );
                      })}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
