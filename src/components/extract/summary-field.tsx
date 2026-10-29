"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Optional } from "@/components/tsi/form-field";
import { FormError } from "@/components/tsi/form-error";
import { Segmented } from "@/components/tsi/sub-nav";
import { TextLink } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { FieldView } from "@/lib/extract/fields-view";

/**
 * D-265. Fields' executive summary row: whether the proposal has one and its page limit, the same
 * choice Draft › Proposal makes, shown at triage so the limit is seen early. It isn't read by the
 * extraction: Signet's reading is the limit the RFP's summary question or instructions give.
 */

export const SUMMARY_FIELD_ID = "executive-summary";

export interface SummaryField {
  on: boolean;
  pages: number | null;
  /** Who said it, and when; null while it is Signet's suggestion. */
  said: { by: string; at: string } | null;
  read: { pages: number; requirement_id: string; label: string | null } | null;
}

export const summaryWords = (s: { on: boolean; pages: number | null }) => (s.on ? (s.pages ? `Yes, ${s.pages.toLocaleString()}-page limit` : "Yes, no page limit") : "No");

/** The row as the Fields table draws every other one. */
export function summaryRow(s: SummaryField): FieldView {
  const words = summaryWords(s);
  return {
    id: SUMMARY_FIELD_ID,
    name: "executive_summary",
    extracted: null,
    normalized: words,
    confirmed: s.said ? words : null,
    confirmed_by: s.said?.by ?? null,
    confirmed_at: s.said?.at ?? null,
    confidence: 1,
    status: s.said ? "human_confirmed" : "found",
    notes: null,
    citations: [],
  };
}

export function SummaryDock({ rfpId, summary, save }: { rfpId: string; summary: SummaryField; save: (rfp_id: string, on: boolean, pages: number) => Promise<{ ok: boolean; message: string }> }) {
  const router = useRouter();
  const [on, setOn] = useState(summary.on);
  const [pages, setPages] = useState<number | null>(summary.pages);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const id = useId();
  const hintId = useId();
  return (
    <form
      className="flex flex-col items-start gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await save(rfpId, on, on ? (pages ?? 0) : 0);
          setError(r.ok ? null : r.message);
          if (r.ok) router.refresh();
        });
      }}
    >
      <p className="text-table text-pretty text-muted-foreground">
        Every proposal has an executive summary unless you say no. The same choice is on <TextLink inline href={`/rfps/${rfpId}/drafting/proposal#proposal-summary`}>Draft › Proposal</TextLink>.
      </p>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-table">Include an executive summary?</legend>
        {/* Its own row, so the pill measures against its own width, not the legend's. */}
        <div>
        <Segmented
          label="Include an executive summary?"
          value={on ? "yes" : "no"}
          onValueChange={(v) => setOn(v === "yes")}
          options={[
            { value: "yes", label: "Yes" },
            { value: "no", label: "No" },
          ]}
        />
        </div>
      </fieldset>
      {on && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="text-table">
            Page limit <Optional />
          </label>
          <div className="flex items-center gap-2">
            <Input
              id={id}
              type="number"
              inputMode="numeric"
              min={1}
              max={50}
              className="w-20 tabular-nums"
              value={pages ?? ""}
              aria-describedby={hintId}
              onChange={(e) => {
                const n = Number.parseInt(e.target.value, 10);
                setPages(Number.isFinite(n) && n >= 1 ? Math.min(n, 50) : null);
              }}
            />
            <span className="text-table text-muted-foreground">{pages === 1 ? "page" : "pages"}</span>
          </div>
          <p id={hintId} className="text-meta text-pretty text-muted-foreground">
            {summary.read ? (
              <>
                Signet read a {summary.read.pages.toLocaleString()}-page limit from <TextLink inline href={`/rfps/${rfpId}/requirements?req=${encodeURIComponent(summary.read.requirement_id)}`}>{summary.read.label ?? "the RFP"}</TextLink>.{" "}
              </>
            ) : (
              "Signet found no page limit for the summary in the RFP. "
            )}
            Blank for no limit.
          </p>
        </div>
      )}
      <Button type="submit" pending={pending}>
        {summary.said ? "Save" : "Confirm"}
      </Button>
      {error && <FormError>{error}</FormError>}
    </form>
  );
}
