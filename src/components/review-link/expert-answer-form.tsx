"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Textarea } from "@/components/ui/textarea";
import { scrollBehavior } from "@/lib/shell/motion";
import { FormError } from "@/components/tsi/form-error";
import type { VerdictWord } from "@/lib/review/verdict-words";
import { VerdictChoice } from "./verdict-choice";
import { READING_NOTE, ReadingList, SendAFile, uploadTo, useFilePick, YourFiles } from "./expert-file-reply";
import type { FileReading } from "@/lib/review/expert-file-link";
import { missingChoice, type ExpertStatement, type StatementChoice } from "@/lib/review/statement-words";
import { StatementChecks } from "./statement-checks";
import { allChosen, GateChoices } from "./gate-choices";
import type { ChoiceList as ChoiceLists } from "@/lib/review/gate-choice-ask";

/**
 * D-337: a question's own link can send files beside the reply box (up to five, D-337b1). On a gate
 * they are supporting files: kept, never read, sent with the verdict, which is still required.
 */
export type AnswerFile =
  | {
      gate?: false;
      reading: FileReading | null;
      /** The link's upload route. */
      upload: string;
      send: (expert_file_read_ids: string[], lines: Record<string, string>) => Promise<{ ok: boolean; message: string }>;
    }
  | {
      gate: true;
      reading: FileReading | null;
      upload: string;
      send: (expert_file_read_ids: string[], note: string, verdict?: VerdictWord, gate_choices?: Record<string, string>) => Promise<{ ok: boolean; message: string }>;
    };

/** Said on a gate when the expert sends without a verdict, with the buttons' own names. */
const CHOOSE_FIRST = "Choose We meet this, We cannot meet this as written, or This is not ours first.";

/**
 * The expert's answer, in their own words, recorded under their name. One field and
 * one button; ⌘↵ sends too. The draft stays in the field if sending fails. On a gate
 * (D-271) they first say whether TSI meets it; "can't" needs a line on why.
 */
export function ExpertAnswerForm({
  firstName,
  gate = false,
  record,
  file,
  lists = [],
  statements = [],
}: {
  firstName: string;
  gate?: boolean;
  record: (answer: string, verdict?: VerdictWord, statements?: StatementChoice[], gate_choices?: Record<string, string>) => Promise<{ ok: boolean; message: string }>;
  file?: AnswerFile;
  /** D-338: short statements to check with Yes, No or Change; never on a gate. */
  statements?: readonly ExpertStatement[];
  /** D-402: on a one-choice gate, the choices; the expert names one with "We meet this". */
  lists?: ChoiceLists[];
}) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [verdict, setVerdict] = useState<VerdictWord | null>(null);
  const [choices, setChoices] = useState<Record<string, StatementChoice>>({});
  // D-402: nothing is chosen until the expert chooses.
  const [picks, setPicks] = useState<Record<string, string>>({});
  const named = gate && verdict === "meets" && lists.length ? picks : undefined;
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const id = useId();
  // Hooks run on every render; the file parts show only when this link can take a file.
  const pick = useFilePick(uploadTo(file?.upload ?? ""), file?.reading ?? null);
  const attached = file?.reading && !file.reading.sent ? file.reading : null;
  // A file waiting to go is the reply; the statements stay unchecked for the writer to see.
  const checks = !gate && !attached ? statements : [];
  const missing = gate
    ? !verdict
      ? attached
        ? CHOOSE_FIRST
        : "Say whether TSI can meet it first."
      : verdict === "cannot" && !text.trim()
        ? "Say in a line why TSI cannot meet it."
        : verdict === "not_ours" && !text.trim()
          ? "Say who should answer: a name or a team."
        : verdict === "meets" && !allChosen(lists, picks)
          ? "Choose which one is true for TSI first."
          : null
    : checks.length
      ? missingChoice(checks, Object.values(choices), text)
      : attached || text.trim()
        ? null
        : "Write your answer first.";
  const send = () => {
    if (missing || pending) return;
    setError(null);
    start(async () => {
      const ids = attached ? attached.files.map((f) => f.expert_file_read_id) : [];
      const qid = attached?.rows[0]?.sme_question_id;
      const r =
        attached && file?.gate
          ? await file.send(ids, text, verdict ?? undefined, named)
          : attached && file && !file.gate && qid
            ? await file.send(ids, { [qid]: text })
            : await record(text, verdict ?? undefined, checks.length ? Object.values(choices) : undefined, named);
      if (!r.ok) return setError(r.message);
      window.scrollTo({ top: 0, behavior: scrollBehavior() });
      router.refresh();
    });
  };
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {gate && (
        <>
          <GateChoices lists={lists} value={picks} onChange={(row, c) => setPicks((m) => ({ ...m, [row]: c }))} name={firstName} readOnly={pending} />
          <p id={`${id}-v`} className="text-title-sm font-semibold">
            Can TSI meet this, {firstName}?
          </p>
          <VerdictChoice labelledBy={`${id}-v`} value={verdict} onChange={setVerdict} disabled={pending} />
        </>
      )}
      {/* With a file waiting, its reading comes first and the box after it, so the reading is what shows when the sheet opens. */}
      {attached && !file?.gate && (
        <>
          <YourFiles reading={attached} pick={pick} note={READING_NOTE} />
          <ReadingList reading={attached} lines={{}} setLine={() => {}} single />
          {attached.status === "reading" && <p className="text-table text-muted-foreground">Signet is still reading. Your files will be sent without its reading.</p>}
          <SendAFile pick={pick} />
        </>
      )}
      {checks.length > 0 && <StatementChecks firstName={firstName} statements={checks} choices={choices} onChange={(c) => setChoices((m) => ({ ...m, [c.statement_id]: c }))} disabled={pending} />}
      <label htmlFor={id} className={gate ? "text-body font-semibold" : "text-title-sm font-semibold"}>
        {gate ? (
          verdict === "cannot" ? (
            "Why not, and what would it take?"
          ) : verdict === "not_ours" ? (
            "Who should answer?"
          ) : (
            <>
              Anything to add? <span className="font-normal text-muted-foreground">Optional</span>
            </>
          )
        ) : attached || checks.length ? (
          <>
            Anything to add, {firstName}? <span className="font-normal text-muted-foreground">Optional</span>
          </>
        ) : (
          `Your answer, ${firstName}`
        )}
      </label>
      <Textarea
        id={id}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
        className={gate || checks.length ? "min-h-24 font-reading text-base pointer-fine:text-reading" : "min-h-40 font-reading text-base pointer-fine:text-reading"}
        placeholder={gate ? (verdict === "cannot" ? "For example: 72 hours is too short; we can commit to 5 business days." : verdict === "not_ours" ? "A name or a team. For example: Compliance, Lisa." : "For example: we hold SOC 2 Type II.") : checks.length ? "You can write a short note." : "Answer in your own words. Plain notes are fine."}
      />
      {file?.gate ? (
        <>
          {attached && <YourFiles reading={attached} pick={pick} note="Signet does not read these files. They help TSI check your answer." />}
          <SendAFile pick={pick} label="Add a supporting file" help="Optional. A file helps TSI check your answer. It does not answer for you." />
        </>
      ) : (
        file && !attached && <SendAFile pick={pick} />
      )}
      {error && (
        <FormError className="text-body">
          {error}
        </FormError>
      )}
      <SubmitButton missing={missing} pending={pending} keys={null} primary={false} className="h-12 w-full text-title-sm sm:w-auto sm:self-start sm:px-6" hintClassName="text-table">
        {attached && !file?.gate ? "Send my reply" : "Send my answer"}
      </SubmitButton>
      <p className="text-table text-muted-foreground">It is saved under your name. The TSI team uses it to write the RFP answer. What you write is not sent to the buyer without changes.</p>
    </form>
  );
}
