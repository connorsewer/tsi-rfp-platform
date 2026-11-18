"use client";

import { useQueryState } from "nuqs";
import { useId, useState } from "react";
import { FIELD_LABEL } from "@/components/tsi/human-act";
import { OutsideWords } from "@/components/tsi/outside-words";
import { TextLink } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { CardView } from "@/lib/actions/cards";
import type { UntrustedSource } from "@/lib/ask/untrusted";
import { cn } from "@/lib/utils";
import { keepAsk } from "./answer";

type Quote = NonNullable<CardView["quotes"]>[number];
type Wording = NonNullable<CardView["wording"]>[number];

/** Whose words a quote from outside TSI is, finishing "In … words" (DESIGN.md Voice, "Outside text is marked"). */
export const WHOSE: Partial<Record<UntrustedSource, string>> = { buyer_file: "the buyer's", intake_email: "the email's", portal_listing: "the portal's" };

/**
 * An always-human card whose words are the record. "From" shows the words Ask's wording came
 * from, read from the record when the card was made, with where they are; words from outside TSI carry the outside mark Ask's
 * answers use. Under them, each field Ask worded, labelled "Ask's wording", for the person to change before pressing. Ask's
 * words never stand alone: a card with no source words is never made.
 */
export function CardWording({
  quotes,
  wording,
  values,
  disabled,
  set,
}: {
  quotes: readonly Quote[];
  wording: readonly Wording[];
  /** What the person has made of each field: Ask's wording until they change it. */
  values: Readonly<Record<string, string>>;
  disabled: boolean;
  set: (name: string, value: string) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <div className="flex min-w-0 flex-col gap-2">
        {quotes.map((q, i) => (
          <SourceWords key={`${q.ref.source_object_id}:${q.ref.locator_value}:${i}`} quote={q} />
        ))}
      </div>
      {wording.map((w) => (
        <WordingField key={w.name} field={w} value={values[w.name] ?? w.value} disabled={disabled} set={(v) => set(w.name, v)} />
      ))}
    </div>
  );
}

/** Past about six lines in the panel, a source's words are clamped there, with "Show all". */
const longWords = (words: string) => words.length > 320 || words.split("\n").length > 6;

/** One place the wording came from: "From <file>, page 3" with a link to it, then its words. */
function SourceWords({ quote }: { quote: Quote }) {
  const [ask] = useQueryState("ask");
  const [all, setAll] = useState(false);
  const where = quote.detail ? `${quote.label}, ${quote.detail}` : quote.label;
  const long = longWords(quote.words);
  const clamp = long && !all && "line-clamp-6";
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="text-meta text-pretty text-tertiary">
        From{" "}
        {quote.href ? (
          <TextLink inline href={keepAsk(quote.href, ask)}>
            {where}
          </TextLink>
        ) : (
          where
        )}
      </p>
      {quote.outside ? (
        <OutsideWords from={WHOSE[quote.outside] ?? "outside TSI's"}>
          <span className={cn("block break-words", clamp)}>{quote.words}</span>
        </OutsideWords>
      ) : (
        <blockquote className={cn("border-l-2 border-border pl-2.5 text-table text-pretty break-words whitespace-pre-line text-muted-foreground", clamp)}>{quote.words}</blockquote>
      )}
      {long && (
        <Button size="sm" variant="ghost" className="self-start" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? "Show less" : "Show all"}
        </Button>
      )}
    </div>
  );
}

/** A field Ask worded, filled with its wording, for the person to read against the source and change. */
function WordingField({ field, value, disabled, set }: { field: Wording; value: string; disabled: boolean; set: (value: string) => void }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className={FIELD_LABEL}>
        {/* The person's own words, from their message, are theirs on the card; Ask wrote none of them. */}
        {field.theirs ? field.label : <>Ask&apos;s wording: {field.label.charAt(0).toLowerCase() + field.label.slice(1)}</>}
      </label>
      {field.kind === "line" ? (
        <Input id={id} value={value} disabled={disabled} onChange={(e) => set(e.currentTarget.value)} />
      ) : (
        <Textarea id={id} rows={3} value={value} disabled={disabled} onChange={(e) => set(e.currentTarget.value)} />
      )}
    </div>
  );
}

/** The fields the person changed from Ask's wording, as a press sends them. */
export function wordingEdits(wording: readonly Wording[] | null, values: Readonly<Record<string, string>>): Record<string, string> {
  const edits: Record<string, string> = {};
  for (const w of wording ?? []) {
    const v = values[w.name];
    if (v !== undefined && v.trim() !== w.value.trim()) edits[w.name] = v.trim();
  }
  return edits;
}
