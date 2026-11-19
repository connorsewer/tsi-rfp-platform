"use client";

import Link from "@/components/ui/link";
import { useQueryState } from "nuqs";
import { useMemo } from "react";
import { placeChangeAction, placeFactAction, redoRfpChange } from "@/app/rfps/[rfp_id]/drafting/actions";
import { ChangesReview } from "@/components/export/changes-review";
import type { ChangeRow } from "@/lib/export/changes-view";
import type { ChangeHome } from "@/lib/library/change-home";
import type { FactHome } from "@/lib/facts/fact-home";
import { keepAsk } from "./answer";
import type { Decided, Part } from "./use-ask";
import { isTool, type ToolPart } from "./work-line";

/** An answer a proposing act left as it was, and why, linked to it. */
export interface LeftAnswer {
  key: string;
  label: string;
  why: string;
  href: string | null;
}

/** The answers a turn's proposing acts left alone, in the order it called them. */
export function leftIn(parts: Part[]): LeftAnswer[] {
  return parts.filter(isTool).flatMap((part) => {
    const p = part as ToolPart;
    const left = p.output?.ok ? (p.output.left as { label?: unknown; why?: unknown } | undefined) : undefined;
    if (typeof left?.label !== "string" || typeof left.why !== "string") return [];
    const rfp_id = p.input?.rfp_id;
    const requirement_id = p.input?.requirement_id;
    const href = typeof rfp_id === "string" && typeof requirement_id === "string" ? `/rfps/${encodeURIComponent(rfp_id)}/drafting?requirement=${encodeURIComponent(requirement_id)}` : null;
    return [{ key: p.toolCallId, label: left.label, why: left.why, href }];
  });
}

/**
 * The new words a turn proposed, read and decided in the panel with the one
 * review Draft › Changes uses: each change accepted, edited first, or rejected, and Accept all over
 * the ones that are ready. Two or fewer show whole; three or more show a line each that opens. An
 * accepted change that touched library words or a registry figure asks where it lives, as on the page.
 *
 * Someone Ask can't act for (its acts off, or a viewer) reads that the changes wait on Draft ›
 * Changes. The answers it left alone follow, each with why and a link to it.
 */
export function TurnChanges({ rows, left, decideHere, decide }: { rows: ChangeRow[]; left: LeftAnswer[]; decideHere: boolean; decide: (input: { change_id: string; decision: "accepted" | "rejected"; edited_text?: string; seen_version?: number }) => Promise<Decided> }) {
  const [ask] = useQueryState("ask");
  // Links keep the panel open on the page they lead to.
  const shown = useMemo(() => rows.map((r) => ({ ...r, href: keepAsk(r.href, ask) })), [rows, ask]);
  const rfpOf = useMemo(() => new Map(rows.map((r) => [r.change_id, r.rfp_id ?? ""])), [rows]);
  if (!rows.length && !left.length) return null;
  const place = (change_id: string, content_item_id: string, home: ChangeHome) => placeChangeAction(rfpOf.get(change_id) ?? "", change_id, content_item_id, home);
  const placeFact = (change_id: string, fact_id: string, home: FactHome) => placeFactAction(rfpOf.get(change_id) ?? "", change_id, fact_id, home);
  const redo = (change_id: string) => redoRfpChange(rfpOf.get(change_id) ?? "", change_id);
  const waiting = rows.filter((r) => r.decision === "pending").length;
  const changesPage = rows.find((r) => r.rfp_id)?.rfp_id;

  return (
    <section aria-label="Proposed changes" className="flex flex-col gap-2.5">
      {rows.length > 0 &&
        (decideHere ? (
          <ChangesReview rows={shown} decide={decide} redo={redo} place={place} placeFact={placeFact} layout={rows.length >= 3 ? "table" : "list"} />
        ) : (
          <p className="text-table text-pretty text-muted-foreground">
            {waiting ? `${waiting === 1 ? "1 proposed change waits" : `${waiting} proposed changes wait`} for a writer on ` : "Its proposed changes are on "}
            {changesPage ? (
              <Link href={keepAsk(`/rfps/${encodeURIComponent(changesPage)}/drafting/changes`, ask)} className="rounded-xs text-foreground underline-offset-2 hover:underline focus-visible:focus-ring">
                Draft › Changes
              </Link>
            ) : (
              "Draft › Changes"
            )}
            .
          </p>
        ))}
      {left.length > 0 && (
        <div className="flex flex-col gap-1 text-table text-pretty">
          <p className="text-muted-foreground">{left.length === 1 ? "1 answer not changed:" : `${left.length} answers not changed:`}</p>
          <ul className="flex flex-col gap-0.5">
            {left.map((l) => (
              <li key={l.key}>
                {l.href ? (
                  <Link href={keepAsk(l.href, ask)} className="rounded-xs font-semibold hover:underline focus-visible:focus-ring">
                    {l.label}
                  </Link>
                ) : (
                  <span className="font-semibold">{l.label}</span>
                )}{" "}
                <span className="text-muted-foreground">{l.why}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
