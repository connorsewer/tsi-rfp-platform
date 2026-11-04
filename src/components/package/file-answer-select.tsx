"use client";

import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ANSWER_HINTS, ANSWER_WORDS, BACKGROUND_ANSWERS, RFP_ANSWERS, type FileAnswer, isFileAnswer } from "@/lib/ingest/file-answer";
import { KEEP_UNREAD } from "@/lib/ingest/file-roles";
import { cn } from "@/lib/utils";

function Item({ value }: { value: FileAnswer }) {
  const hint = ANSWER_HINTS[value];
  return (
    <SelectItem value={value} label={ANSWER_WORDS[value]}>
      {hint ? (
        <span className="flex min-w-0 flex-col">
          <span>{ANSWER_WORDS[value]}</span>
          <span className="text-meta text-pretty whitespace-normal text-muted-foreground">{hint}</span>
        </span>
      ) : (
        ANSWER_WORDS[value]
      )}
    </SelectItem>
  );
}

/**
 * D-384: "What is this file?", one grouped list. The answers that are part of the RFP, then background, then keep without
 * reading (offered only as a file is added, before it is read). An empty value shows "Choose".
 */
export function FileAnswerSelect({
  id,
  value,
  onChange,
  keepUnread = false,
  invalid,
  className,
  "aria-label": ariaLabel,
}: {
  id?: string;
  value: FileAnswer | "";
  onChange: (answer: FileAnswer) => void;
  /** Offer "Keep without reading". Only before a file is read. */
  keepUnread?: boolean;
  invalid?: boolean;
  className?: string;
  "aria-label"?: string;
}) {
  return (
    <Select value={value || null} onValueChange={(v) => typeof v === "string" && isFileAnswer(v) && onChange(v)}>
      <SelectTrigger id={id} aria-label={ariaLabel} aria-invalid={invalid || undefined} className={cn("w-full", className)}>
        <SelectValue placeholder="Choose">{value ? <span className="min-w-0 truncate">{ANSWER_WORDS[value]}</span> : null}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {RFP_ANSWERS.map((a) => (
            <Item key={a} value={a} />
          ))}
        </SelectGroup>
        <SelectSeparator />
        <SelectGroup>
          <SelectLabel>Background, not part of the RFP</SelectLabel>
          {BACKGROUND_ANSWERS.map((a) => (
            <Item key={a} value={a} />
          ))}
        </SelectGroup>
        {(keepUnread || value === KEEP_UNREAD) && (
          <>
            <SelectSeparator />
            <SelectGroup>
              <Item value={KEEP_UNREAD} />
            </SelectGroup>
          </>
        )}
      </SelectContent>
    </Select>
  );
}
