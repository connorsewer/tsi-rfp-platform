"use client";

import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ANSWER_HINTS, ANSWER_WORDS, BACKGROUND_ANSWERS, GUESS_PREFIX, RFP_ANSWERS, SIGNET, SIGNET_WORDS, type FileAnswer, type FileChoice, isFileChoice } from "@/lib/ingest/file-answer";
import { KEEP_UNREAD } from "@/lib/ingest/file-roles";
import { LINK_ALONE } from "@/components/tsi/text-link";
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

/** The words for a choice on its trigger: Signet's choice says who decides, with the name guess when there is one. */
function choiceWords(value: FileChoice, signet: keyof typeof SIGNET_WORDS, guess?: FileAnswer | null): string {
  if (value !== SIGNET) return ANSWER_WORDS[value];
  if (!guess) return SIGNET_WORDS[signet];
  // Adding: the guess from the name, marked as Signet's. Set: the answer Signet gave after reading.
  return signet === "adding" ? `${GUESS_PREFIX}${ANSWER_WORDS[guess]}` : ANSWER_WORDS[guess];
}

/**
 * D-384: "What is this file?", one grouped list. Item 4 S1: Signet's own choice first (Signet decides after reading the
 * file), then the answers that are part of the RFP, then background, then keep without reading (offered only as a file is
 * added, before it is read). Nothing is ever required: a file nobody answered is Signet's.
 * `look="link"`: the trigger reads as a role a person presses to change (Add files).
 */
export function FileAnswerSelect({
  id,
  value,
  onChange,
  keepUnread = false,
  signet,
  guess,
  look = "field",
  className,
  "aria-label": ariaLabel,
}: {
  id?: string;
  value: FileChoice;
  onChange: (answer: FileChoice) => void;
  /** Offer "Keep without reading". Only before a file is read. */
  keepUnread?: boolean;
  /** Offer Signet's choice, in the words for adding a file or for a file already read. */
  signet?: keyof typeof SIGNET_WORDS;
  /** Shown while the choice is Signet's: the guess from the file name (adding), or the answer Signet gave (set). */
  guess?: FileAnswer | null;
  look?: "field" | "link";
  className?: string;
  "aria-label"?: string;
}) {
  const words = choiceWords(value, signet ?? "set", guess);
  return (
    <Select value={value} onValueChange={(v) => typeof v === "string" && isFileChoice(v) && onChange(v)}>
      <SelectTrigger
        id={id}
        aria-label={ariaLabel}
        className={cn(
          look === "field"
            ? "w-full"
            : cn(LINK_ALONE, "h-auto w-fit max-w-full border-0 bg-transparent p-0 text-left text-table whitespace-normal shadow-none focus-visible:border-0 dark:bg-transparent dark:hover:bg-transparent [&>svg]:hidden *:data-[slot=select-value]:line-clamp-none"),
          className,
        )}
      >
        <SelectValue>{look === "field" ? <span className="min-w-0 truncate">{words}</span> : <span className="min-w-0 text-pretty">{words}</span>}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {signet && (
          <>
            <SelectGroup>
              <SelectItem value={SIGNET} label={SIGNET_WORDS[signet]}>
                {SIGNET_WORDS[signet]}
              </SelectItem>
            </SelectGroup>
            <SelectSeparator />
          </>
        )}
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
