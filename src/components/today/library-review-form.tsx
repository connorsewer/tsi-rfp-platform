"use client";

import { Optional } from "@/components/tsi/form-field";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { FIELD_LABEL, HELP, LEGEND, RADIO, choiceClass, useMoveOn } from "@/components/tsi/human-act";
import { useHeldKeys, useRestore, useUndo } from "@/components/shell/undo";
import { SubmitButton } from "@/components/tsi/submit-button";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { TRUST_CHOICES, TRUST_CHOICE_SPEC, type TrustChoice } from "@/lib/library/trust-decision";
import type { LibraryReviewItem } from "@/lib/today/detail";
import { BeforeApproveBlock } from "@/components/library/before-approve";
import { ActBar, DetailScroll } from "./act-parts";
import { RichBlocks } from "@/components/tsi/rich-text";
import { FormError } from "@/components/tsi/form-error";

/**
 * library_review inline. The next library item in the act's order, its text and facts,
 * and the item page's trust decision: the same five choices and note rules, posted to the
 * same `recordTrustDecision` action. Recording one loads the next; nothing is preselected.
 */
export function LibraryReviewForm({
  items: all,
  total: allTotal,
  actorName,
  head,
  action,
}: {
  items: LibraryReviewItem[];
  total: number;
  actorName: string;
  nextHref: string;
  head: React.ReactNode;
  action: (id: string, input: { choice: string; note?: string; conditions?: string }) => Promise<{ ok: boolean; message: string }>;
}) {
  const ids = useId();
  const router = useRouter();
  const [currentId, setCurrentId] = useState(all[0]?.id ?? "");
  const [choice, setChoice] = useState<TrustChoice | null>(null);
  const [note, setNote] = useState("");
  const [conditions, setConditions] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { hold } = useUndo();
  // D-100: a decision leaves the list at once and waits for Undo.
  const heldKeys = useHeldKeys();
  const items = all.filter((i) => !heldKeys.includes(`trust:${i.id}`));
  const total = allTotal - (all.length - items.length);
  const restore = (d: { id: string; choice: TrustChoice | null; note: string; conditions: string }) => {
    setCurrentId(d.id);
    setChoice(d.choice);
    setNote(d.note);
    setConditions(d.conditions);
    setError(null);
  };
  const moveOn = useMoveOn(restore);
  useRestore("trust:*", restore);

  const index = Math.max(0, items.findIndex((i) => i.id === currentId));
  const item = items[index] ?? null;
  const spec = choice ? TRUST_CHOICE_SPEC[choice] : null;
  // Approving over a blocked claim or a contradicted figure needs a reason (A-02).
  const noteNeeded = spec?.needs === "note" || (!!item?.checks.blocking && (choice === "approve_trusted" || choice === "approve_conditions"));
  const missing = !spec
    ? "Pick a decision"
    : spec.needs === "conditions" && !conditions.trim()
      ? "Write the conditions"
      : noteNeeded && !note.trim()
        ? "Write why"
        : null;

  function pick(id: string) {
    setCurrentId(id);
    setChoice(null);
    setNote("");
    setConditions("");
    setError(null);
  }

  if (!item) return null;
  const trust = encode("trust", item.trust);

  return (
    <form
      data-act-form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        if (!choice || missing) return;
        setError(null);
        const input = { choice, note, conditions };
        const commit = () => action(item.id, input);
        const what = `${TRUST_CHOICE_SPEC[choice].label}: ${item.title}`;
        const data = { id: item.id, ...input };
        const rest = items.filter((i) => i.id !== item.id);
        // The act ends when this was the last item it counted.
        if (total <= 1 || (rest.length === 0 && total <= items.length)) {
          moveOn.record(commit, { what, data });
          return;
        }
        hold({ key: `trust:${item.id}`, message: what, back: `${window.location.pathname}${window.location.search}`, data, commit });
        pick(rest[Math.min(index, rest.length - 1)]?.id ?? "");
        // The list holds a page of items; the rest come in once this one is written.
        if (rest.length === 0) router.refresh();
      }}
    >
      <DetailScroll>
        {head}
        <section aria-labelledby={`${ids}-title`} className="mt-5 flex flex-col gap-3">
          <div className="flex items-baseline gap-2">
            <h3 id={`${ids}-title`} className="min-w-0 text-title-sm font-semibold text-pretty">
              {item.title}
            </h3>
            <span className="ml-auto shrink-0 text-meta text-muted-foreground tabular-nums">{total} to go</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-table text-muted-foreground">
            Now <GovernanceChip family={trust.family} label={trust.label} icon={trust.icon} />
            <Link href={`/content/${item.id}`} className="text-link underline-offset-2 hover:underline outline-none focus-visible:focus-ring rounded-xs">
              Open the item
            </Link>
          </div>
          <div className="max-h-64 overflow-y-auto rounded-sm border border-border bg-surface px-3 py-2 text-table leading-5 text-pretty">
            <RichBlocks text={item.body} blockClassName="mb-2 last:mb-0" />
          </div>
          <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-table">
            {item.facts.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-meta text-muted-foreground">{k}</dt>
                <dd className="min-w-0 break-words">{v}</dd>
              </div>
            ))}
          </dl>
          <BeforeApproveBlock checks={item.checks} quiet />

          <fieldset className="border-t border-border pt-4">
            <legend className={LEGEND}>Decision</legend>
            <div className="grid gap-1.5 @xl:grid-cols-2">
              {TRUST_CHOICES.map((c) => (
                <label key={c} className={choiceClass(choice === c)} title={TRUST_CHOICE_SPEC[c].hint}>
                  <input type="radio" name="today_trust_choice" value={c} checked={choice === c} onChange={() => setChoice(c)} className={RADIO} />
                  <span className="min-w-0 flex-1 truncate">{TRUST_CHOICE_SPEC[c].label}</span>
                </label>
              ))}
            </div>
            {spec && <p className={`${HELP} mt-1.5`}>{spec.hint}</p>}
          </fieldset>
          {choice === "approve_conditions" && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${ids}-conditions`} className={FIELD_LABEL}>
                Conditions
              </label>
              <Textarea id={`${ids}-conditions`} value={conditions} onChange={(e) => setConditions(e.target.value)} className="min-h-14" rows={2} placeholder="Canada only. Not for healthcare RFPs." />
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-note`} className={FIELD_LABEL}>
              Why {!noteNeeded && <Optional />}
            </label>
            <Textarea id={`${ids}-note`} value={note} onChange={(e) => setNote(e.target.value)} className="min-h-14" rows={2} placeholder="Saved with your name" />
          </div>
          {error && (
            <FormError>
              {error}
            </FormError>
          )}
        </section>
      </DetailScroll>
      <ActBar actor={actorName}>
        {items.length > 1 && (
          <Button type="button" variant="ghost" onClick={() => pick(items[(index + 1) % items.length].id)}>
            Skip for now
          </Button>
        )}
        <SubmitButton hintBefore missing={missing && `${missing}.`}>
          {spec?.act ?? "Record decision"}
        </SubmitButton>
      </ActBar>
    </form>
  );
}
