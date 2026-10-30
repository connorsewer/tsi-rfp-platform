"use client";

import { ChevronRight } from "lucide-react";
import { ChoiceSelect, type ChoiceOption } from "@/components/tsi/choice-select";
import { BACKGROUND_KINDS, KEEP_UNREAD, KIND_FIELD, KIND_WORDS, isKind } from "@/lib/ingest/file-roles";
import { pickedKey } from "@/lib/ingest/picked-files";
import { cn } from "@/lib/utils";

/**
 * Add files: which picked files are background, not part of the RFP (an earlier round, a buyer report, a past bid, a
 * contract). Folded away until opened (the default is Part of this RFP). Kinds are kept by `pickedKey`, as the ticks are,
 * and each row sends one hidden value so the server pairs them with the files; "" is a file that is part of the RFP.
 */
export type Kinds = Record<string, string>;

export const kindOf = (kinds: Kinds, file: File): string => kinds[pickedKey(file)] ?? "";
export const isBackgroundPick = (kinds: Kinds, file: File): boolean => isKind(kindOf(kinds, file));

const PART_OF_RFP = "rfp";
// D-283: one set saying how Signet uses the file: part of the RFP, background of a kind, or kept without reading.
const OPTIONS: ChoiceOption[] = [
  { value: PART_OF_RFP, label: "Part of this RFP" },
  ...BACKGROUND_KINDS.filter((k) => k !== KEEP_UNREAD).map((k) => ({ value: k, label: `Background: ${(k === "background" ? "Other" : KIND_WORDS[k]).toLowerCase()}` })),
  { value: KEEP_UNREAD, label: "Keep without reading", hint: "Stored, never read, so Ask and drafting never see it. Choose it now: a file read once cannot be unread." },
];

export function KindPick({ file, kind, open, onChange }: { file: File; kind: string; open: boolean; onChange: (kind: string) => void }) {
  return (
    <>
      <input type="hidden" name={KIND_FIELD} value={kind} />
      {open && (
        <div className="order-last basis-full pb-1">
        <ChoiceSelect
          value={kind || PART_OF_RFP}
          onValueChange={(v) => onChange(v === PART_OF_RFP ? "" : v)}
          options={OPTIONS}
          aria-label={`How Signet uses ${file.name}`}
          className="h-7 w-full text-meta"
        />
        </div>
      )}
    </>
  );
}

export function KindDisclosure({ open, onToggle, chosen }: { open: boolean; onToggle: () => void; chosen: number }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="inline-flex w-fit items-center gap-1 rounded-xs text-meta text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring"
    >
      <ChevronRight aria-hidden className={cn("size-3.5 transition-transform", open && "rotate-90")} />
      Some of these are background, not part of the RFP{chosen > 0 && !open ? ` (${chosen} chosen)` : ""}
    </button>
  );
}

export function kindHelp(count: number): string | null {
  if (count === 0) return null;
  return `No requirements are listed from ${count === 1 ? "a background file" : "background files"}. Ask can read and cite ${count === 1 ? "it" : "them"}, unless it is kept without reading.`;
}
