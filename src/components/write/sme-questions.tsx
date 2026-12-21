"use client";

import { tsiDayOf } from "@/lib/time/days";
import { Workbench, WorkbenchHead, WorkbenchSection } from "@/components/tsi/workbench";
import { MoreMenu } from "@/components/tsi/more-menu";
import { DropdownMenuItem, DropdownMenuShortcut } from "@/components/ui/dropdown-menu";
import { ListToolbar } from "@/components/tsi/list-toolbar";
import { monthDay } from "@/lib/format/date";
import { Segmented } from "@/components/tsi/sub-nav";
import { useRouter } from "next/navigation";
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { useKeys } from "@/components/shell/keymap";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { usePaletteActs } from "@/components/shell/palette-context";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import {
  ActFooter,
  FIELD_LABEL,
  HELP,
  submitOnModEnter,
  useActSubmit,
  type ActResult,
} from "@/components/tsi/human-act";
import { PendingApproval } from "@/components/tsi/pending-approval";
import { SubmitButton } from "@/components/tsi/submit-button";
import { StatePill } from "@/components/tsi/state-pill";
import { LateMark } from "@/components/tsi/deadline-chip";
import { deadlineState } from "@/lib/rfp/deadline-state";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  SME_FILTERS,
  inFilter,
  isOverdue,
  type SmeFilter,
  type SmeRow,
} from "@/lib/review/sme-rows";
import { actorName } from "@/lib/shell/people";
import { ExpertStatements, StatementsAnswer, type StatementsAct } from "./expert-statements";
import { CheckedStatements } from "@/components/review-link/checked-statements";
import { usePolicy } from "@/components/policy/policy-provider";
import { dayInZone, readInstant, teamZone } from "@/lib/time/zone";
import { cn } from "@/lib/utils";
import { ROLE } from "@/lib/design/roles";
import { askLine, groupByExpert } from "@/lib/review/by-expert";
import { ExpertDue, useUsualDueDay } from "./expert-due";
import { dueWords, workdays } from "@/lib/review/due-choice";
import { LinkBox } from "./link-box";
import { ExpertFiles, filledWords, recordedWith } from "./expert-files";
import { useEmailOn } from "@/components/shell/email-provider";
import { firstName } from "@/lib/text/first-name";
import { useZone } from "@/components/shell/zone";
import { FormError } from "@/components/tsi/form-error";
import { useCanWrite, WhoCan } from "@/components/shell/who-can";
import { DatePicker } from "@/components/tsi/date-picker";
import { Optional } from "@/components/tsi/form-field";
import { Input } from "@/components/ui/input";
import { NEW_PERSON } from "@/lib/intake/outcomes";
import type { PersonChoice } from "@/lib/intake/intake-view";
import { TextLink, LINK_INLINE } from "@/components/tsi/text-link";
import { ExpertCopy } from "./expert-copy";
import { SendToExpert } from "./send-to-expert";
import { ReqLabel } from "@/components/tsi/req-label";

const FILTER_KEYS = SME_FILTERS.map((f) => f.key);
/** D-527: By person draws one group per expert; By document keeps the RFP's order. */
const VIEWS = ["person", "document"] as const;

/** D-332: a late question's words, "Late 7 days", from its due time. */
function lateFor(r: SmeRow, now: Date): string {
  const state = deadlineState(r.due_at, null, now);
  return state?.kind === "late" ? state.words : "Late";
}

function statusWord(r: SmeRow): string {
  if (r.status === "pending_dispatch_approval") return "Needs approval";
  return label(r.status);
}

async function copyQuestion(r: SmeRow) {
  try {
    await navigator.clipboard.writeText(`${r.subject}\n\n${r.body}`);
    toast("Copied. Send it from your own mail.");
  } catch {
    toast.error(
      "The browser did not let Signet copy the text. Select the text and copy it yourself.",
    );
  }
}

/** Chips only where a row differs: waiting on you is a pill, late is the one late mark (D-332), the rest are words. */
function RowState({ row, now, live }: { row: SmeRow; now: Date; live: boolean }) {
  if (row.status === "pending_dispatch_approval")
    return <StatePill mine>{statusWord(row)}</StatePill>;
  if (isOverdue(row, now, live)) return <LateMark size="sm" words={lateFor(row, now)} />;
  return (
    <span className="shrink-0 text-meta text-muted-foreground">
      {/* A question the sweep marked late, once the RFP's deadline has gone by: open, and no longer late. */}
      {row.status === "overdue" ? "Open" : statusWord(row)}
    </span>
  );
}

/** "Danielle (Dani) Smathers" goes by Dani. */

export type MadeLink = {
  id: string;
  path: string;
  expires_at?: string;
  emailed_to?: string | null;
};

export function ApproveDispatch({
  rfpId,
  row,
  actorName: actor,
  approve,
  focusRef,
  onLink,
  quiet = false,
}: {
  rfpId: string;
  row: SmeRow;
  actorName: string;
  approve: (rfp_id: string, fd: FormData) => Promise<ActResult>;
  focusRef?: React.RefObject<HTMLFormElement | null>;
  /** B6: Send all to this expert is the primary, so this one is the quiet "only this question". */
  quiet?: boolean;
  /** Approving makes the expert's link, shown once. */
  onLink?: (link: MadeLink) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [who, setWho] = useState("");
  const due = usePolicy("question_due_days");
  // D-300: when the answer is due, picked as it goes out. A day picked while it waited opens picked.
  const usualDue = useUsualDueDay();
  const [day, setDay] = useState(row.due_at ? tsiDayOf(row.due_at) : "");
  const emailOn = useEmailOn();
  const pickId = useId();
  const { pending, run } = useActSubmit(
    rfpId,
    approve,
    (r) =>
      r.path &&
      onLink?.({
        id: row.id,
        path: r.path,
        expires_at: r.expires_at,
        emailed_to: r.emailed_to,
      }),
    {
      // The expert's link is shown once, so approving is written at once, never held (D-100).
      hold: false,
    },
  );
  // Nobody on file for this subject area, so the approver picks who to ask right here.
  const missing = row.person || who ? null : "Choose who to ask.";
  return (
    <form
      ref={focusRef}
      className="flex flex-col gap-2"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData();
        fd.set("sme_question_id", row.id);
        if (!row.person && who) fd.set("sme_person_id", who);
        fd.set("due", day || usualDue);
        run(fd, setError);
      }}
    >
      {!row.person && row.candidates && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={pickId} className={FIELD_LABEL}>
            Who should answer? Nobody owns {label(row.domain).toLowerCase()}{" "}
            yet.
          </label>
          <ChoiceSelect
            id={pickId}
            value={who}
            onValueChange={setWho}
            placeholder="Choose a person"
            className="max-w-sm"
            options={row.candidates.map((p) => ({
              value: p.id,
              label: (
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="truncate">{p.name}</span>
                  {p.department && (
                    <span className="truncate text-meta text-muted-foreground">
                      {p.department}
                    </span>
                  )}
                </span>
              ),
            }))}
          />
        </div>
      )}
      <ExpertDue value={day || usualDue} onChange={setDay} />
      <p className={HELP}>
        {row.link.has
          ? `When you approve, the question goes on ${row.person ? `${firstName(row.person.name)}\u2019s expert link` : "their link"}. They already have this link. Nothing is sent.`
          : `When you approve, Signet makes ${row.person ? `${firstName(row.person.name)}\u2019s expert link` : "their link"}. They can answer on any device. ${emailOn ? "Signet emails them the question and the link." : "Nothing is sent. You copy the link and send it yourself."}`}
        {due.status === "pending_approval" && (
          <>
            {" "}
            <PendingApproval
              subject={`The usual ${workdays(due.value)}`}
              approver={due.approver}
              href="/policy#sme.default_question_due_days"
              className="align-baseline"
            />
          </>
        )}
      </p>
      {row.marked && (
        <p className={HELP}>
          Ask drafted this in a conversation that read text from outside TSI, so
          read it before you approve.
        </p>
      )}
      <ActFooter
        act={quiet ? "Approve only this question" : "Approve and make link"}
        primary={!quiet}
        variant={quiet ? "outline" : undefined}
        actorName={actor}
        pending={pending}
        missing={missing}
        error={error}
      />
    </form>
  );
}

export function RecordAnswer({
  rfpId,
  row,
  actorName: actor,
  record,
  focusRef,
  names,
}: {
  rfpId: string;
  row: SmeRow;
  actorName: string;
  record: (rfp_id: string, fd: FormData) => Promise<ActResult>;
  focusRef?: React.RefObject<HTMLTextAreaElement | null>;
  names?: Map<string, string>;
}) {
  const [text, setText] = useState("");
  // D-337b2: the box holds lines Signet found in a file, until the writer clears it.
  const [filled, setFilled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const { pending, run } = useActSubmit(rfpId, record, () => setText(""), {
    snapshot: () => text,
    restore: setText,
  });
  const missing = text.trim() ? null : "Paste what they said.";
  const files = row.writerFiles;
  return (
    <form
      className="flex flex-col gap-2"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData();
        fd.set("sme_question_id", row.id);
        fd.set("answer_text", text.trim());
        // D-337b2: the files the expert emailed go with this answer; the server checks each again.
        for (const f of recordedWith(files)) fd.append("expert_file_read_id", f);
        run(fd, setError);
      }}
    >
      {/* D-358 (Design): the placeholder says it; the label stays for a screen reader. */}
      <label htmlFor={id} className="sr-only">
        Their answer
      </label>
      {filled && files && text.trim() && (
        <p className="text-table text-pretty text-gov-unverified">{filledWords(files)}</p>
      )}
      <Textarea
        ref={focusRef}
        id={id}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          if (!e.target.value.trim()) setFilled(false);
        }}
        className="min-h-20"
        placeholder="Their answer, as they gave it"
      />
      {files && (
        <ExpertFiles
          rfpId={rfpId}
          questionId={row.id}
          files={files}
          names={names}
          onUse={(lines) => {
            // Under what the writer typed, after a blank line; pressed again, the same lines are not added twice.
            setText((t) => (t.includes(lines) ? t : t.trim() ? `${t.trimEnd()}\n\n${lines}` : lines));
            setFilled(true);
          }}
        />
      )}
      <ActFooter
        act="Record answer"
        // D-358 (Design): the approve rule, said once, on the act it is about.
        tip="Recording this answer does not approve the linked answer. Approve it in Answers."
        actorName={actor}
        pending={pending}
        missing={missing}
        error={error}
      />
    </form>
  );
}

/**
 * When the question is due, changed where the date is shown. The
 * day picked means the end of that day; an open link on the question shows the new date too.
 */
function DueEditor({
  rfpId,
  row,
  now,
  setDue,
  onDone,
}: {
  rfpId: string;
  row: SmeRow;
  now: Date;
  setDue: (rfp_id: string, fd: FormData) => Promise<ActResult>;
  /** D-358: the editor opens from the detail's More menu and closes itself on Save or Cancel. */
  onDone: () => void;
}) {
  const today = dayInZone(now, teamZone());
  const editing = true;
  const setEditing = (on: boolean) => {
    if (!on) onDone();
  };
  const [day, setDay] = useState(() => { const at = readInstant(row.due_at); return at ? dayInZone(at, teamZone()) : today; });
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const { pending, run } = useActSubmit(rfpId, setDue, () => setEditing(false));
  // Esc leaves the edit while focus is inside it (docs/ui/interaction.md, Keys).
  const formRef = useRef<HTMLFormElement>(null);
  useKeys(
    [
      {
        keys: "escape", moves: true,
        label: "Cancel the new due date",
        enabled: editing,
        run: () => setEditing(false),
      },
    ],
    { within: formRef, group: "Expert question" },
  );
  return (
    <form
      ref={formRef}
      className="flex basis-full flex-wrap items-center gap-2 text-meta"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending || !day) return;
        const fd = new FormData();
        fd.set("sme_question_id", row.id);
        fd.set("due", day);
        run(fd, setError);
      }}
    >
      <label htmlFor={id}>Due by the end of</label>
      <DatePicker
        id={id}
        min={today}
        value={day}
        autoFocus
        onChange={setDay}
        className="h-7 w-40 px-1.5 text-meta"
      />
      <SubmitButton
        missing={day ? null : "Choose a day."}
        pending={pending}
        keys={null}
        primary={false}
        variant="outline"
        className="h-6 gap-1 px-2 text-meta"
        hintClassName="order-last basis-full"
      >
        Save
      </SubmitButton>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        onClick={() => setEditing(false)}
      >
        Cancel
      </Button>
      {error && (
        <FormError inline className="basis-full">
          {error}
        </FormError>
      )}
    </form>
  );
}

/**
 * D-210. Rewording a question before the expert answers: the subject and the words, in place. Once its link
 * is out, the link shows the new words and an email already sent keeps the earlier ones; the act says so.
 */
function WordsEditor({
  rfpId,
  row,
  reword,
}: {
  rfpId: string;
  row: SmeRow;
  reword: (rfp_id: string, fd: FormData) => Promise<ActResult>;
}) {
  const [editing, setEditing] = useState(false);
  const [subject, setSubject] = useState(row.subject);
  const [body, setBody] = useState(row.body);
  const [error, setError] = useState<string | null>(null);
  const subjectId = useId();
  const bodyId = useId();
  const { pending, run } = useActSubmit(rfpId, reword, () => setEditing(false));
  const formRef = useRef<HTMLFormElement>(null);
  useKeys(
    [
      {
        keys: "escape", moves: true,
        label: "Cancel the rewording",
        enabled: editing,
        run: () => setEditing(false),
      },
    ],
    { within: formRef, group: "Expert question" },
  );
  if (!editing) {
    return (
      <>
        <p className="text-body whitespace-pre-wrap text-pretty">{row.body}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setSubject(row.subject);
            setBody(row.body);
            setError(null);
            setEditing(true);
          }}
        >
          Edit words
        </Button>
      </>
    );
  }
  const missing = !subject.trim()
    ? "Give the question a subject."
    : !body.trim()
      ? "Write the question."
      : null;
  return (
    <form
      ref={formRef}
      className="flex w-full flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending || missing) return;
        const fd = new FormData();
        fd.set("sme_question_id", row.id);
        fd.set("subject", subject);
        fd.set("body", body);
        run(fd, setError);
      }}
      onKeyDown={submitOnModEnter}
    >
      <label htmlFor={subjectId} className={FIELD_LABEL}>
        Subject
      </label>
      <Input
        id={subjectId}
        value={subject}
        onChange={(e) => setSubject(e.target.value)}
        autoComplete="off"
      />
      <label htmlFor={bodyId} className={FIELD_LABEL}>
        Question
      </label>
      <Textarea
        id={bodyId}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={8}
        autoFocus
      />
      {row.dispatch && (
        <p className="text-meta text-muted-foreground">
          Its link shows the new words. An email already sent keeps the earlier
          ones.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton
          missing={missing}
          pending={pending}
          keys={null}
          primary={false}
          variant="outline"
        >
          Save words
        </SubmitButton>
        <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </div>
      {error && <FormError inline>{error}</FormError>}
    </form>
  );
}

/** Passing a question to someone else: the picker lists People, and a super admin can add someone not listed right here. */
export interface ExpertChange {
  set: (rfp_id: string, fd: FormData) => Promise<ActResult>;
  people: PersonChoice[];
  /** Left out for anyone but a super admin: adding someone new is theirs. */
  addPerson?: (
    name: string,
    email: string,
  ) => Promise<{ ok: boolean; error?: string; person_id?: string }>;
}

/**
 * Who is asked, changed beside the due date. A link already made was for the earlier expert, so
 * the message says it stopped. "Someone not listed" adds them to People first, with a name and an email.
 */
function ExpertEditor({
  rfpId,
  row,
  change,
  onDone,
}: {
  rfpId: string;
  row: SmeRow;
  change: ExpertChange;
  /** D-358: the editor opens from the detail's More menu and closes itself on Save or Cancel. */
  onDone: () => void;
}) {
  const editing = true;
  const setEditing = (on: boolean) => {
    if (!on) onDone();
  };
  const [who, setWho] = useState(row.person?.id ?? "");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [adding, startAdd] = useTransition();
  const id = useId();
  const { pending, run } = useActSubmit(rfpId, change.set, () =>
    setEditing(false),
  );
  const formRef = useRef<HTMLFormElement>(null);
  // D-358: it opens from the More menu, so focus goes to its first control (the due date editor's picker takes autoFocus).
  useEffect(() => {
    formRef.current?.querySelector<HTMLElement>("button, input, select, textarea")?.focus();
  }, []);
  useKeys(
    [
      {
        keys: "escape", moves: true,
        label: "Cancel changing the expert",
        enabled: editing,
        run: () => setEditing(false),
      },
    ],
    { within: formRef, group: "Expert question" },
  );
  const missing = !who
    ? "Choose who to ask."
    : who === NEW_PERSON && !name.trim()
      ? "Give their name."
      : null;
  return (
    <form
      ref={formRef}
      className="flex basis-full flex-col gap-2 text-meta"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (pending || adding || missing) return;
        const send = (person_id: string) => {
          const fd = new FormData();
          fd.set("sme_question_id", row.id);
          fd.set("sme_person_id", person_id);
          run(fd, setError);
        };
        if (who !== NEW_PERSON || !change.addPerson) return send(who);
        const add = change.addPerson;
        startAdd(async () => {
          const added = await add(name.trim(), email.trim());
          if (!added.ok || !added.person_id)
            return setError(added.error ?? "They were not added.");
          send(added.person_id);
        });
      }}
    >
      <label htmlFor={id} className={FIELD_LABEL}>
        Who should answer
      </label>
      <ChoiceSelect
        id={id}
        value={who}
        onValueChange={setWho}
        placeholder="Choose a person"
        className="max-w-sm"
        options={[
          ...change.people.map((p) => ({
            value: p.person_id,
            label: (
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="truncate">{p.name}</span>
                {p.hint && (
                  <span className="truncate text-meta text-muted-foreground">
                    {p.hint}
                  </span>
                )}
              </span>
            ),
          })),
          ...(change.addPerson
            ? [
                {
                  value: NEW_PERSON,
                  label: (
                    <span className="text-muted-foreground">
                      Someone not listed
                    </span>
                  ),
                },
              ]
            : []),
        ]}
      />
      {who === NEW_PERSON && (
        <div className="grid max-w-xl gap-3 @md:grid-cols-2">
          <label className="flex flex-col gap-1.5">
            <span className={FIELD_LABEL}>Name</span>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={`${FIELD_LABEL} flex items-center gap-1`}>
              Email <Optional />
            </span>
            <Input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="off"
            />
          </label>
        </div>
      )}
      <p className={HELP}>
        {who === NEW_PERSON
          ? "They go on People with this name and email, with no sign-in."
          : row.status === "pending_dispatch_approval"
            ? "The question stays as written and waits for your approval."
            : "A link already made was for the earlier expert and stops working. If they have an expert link, it goes on that."}
      </p>
      <div className="flex items-center gap-2">
        <SubmitButton
          missing={missing}
          pending={pending || adding}
          keys={null}
          primary={false}
          variant="outline"
          className="h-6 gap-1 px-2 text-meta"
          hintClassName="order-last basis-full"
        >
          Save
        </SubmitButton>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => setEditing(false)}
        >
          Cancel
        </Button>
      </div>
      {error && <FormError inline>{error}</FormError>}
    </form>
  );
}

/**
 * write-sme.md Questions view (WO-UI-25): every expert question on the RFP in one list,
 * the open one in the detail with its routing, the answer it hangs off, the body to
 * copy, and the two acts. Nothing here sends anything (rule 8).
 */
/** D-022. The person asked is away today. */
const awayNow = (r: SmeRow, now: Date) =>
  !!r.person?.away_until && r.person.away_until >= dayInZone(now, teamZone());

export function SmeQuestions({
  rfpId,
  rows,
  nowIso,
  roster,
  actorName: actor = "Nikki Parker",
  approve,
  record,
  setDue,
  expert,
  reword,
  statements,
  toolbar,
  sendAll,
  live = true,
}: {
  rfpId: string;
  rows: SmeRow[];
  nowIso: string;
  /** `asksLive` for the RFP (D-332): false once its deadline has gone by, so no question is late or waiting. */
  live?: boolean;
  roster: Record<string, string>;
  actorName?: string;
  approve: (rfp_id: string, fd: FormData) => Promise<ActResult>;
  record: (rfp_id: string, fd: FormData) => Promise<ActResult>;
  /** Moves a question's due date. Left out, the date reads only. */
  setDue?: (rfp_id: string, fd: FormData) => Promise<ActResult>;
  /** Changes who is asked. Left out, the name reads only. */
  expert?: ExpertChange;
  /** D-210: rewords the question before it is answered. Left out, the words read only. */
  reword?: (rfp_id: string, fd: FormData) => Promise<ActResult>;
  /** D-338: makes or sets the statements the expert checks. Left out, they read only. */
  statements?: StatementsAct;
  /** The list's act (Ask an expert), at the inline end of its toolbar. */
  toolbar: React.ReactNode;
  /** Signet Lite B6: sends one expert every question waiting for them. Left out, each question goes on its own. */
  sendAll?: (rfp_id: string, sme_person_id: string, sme_question_ids: string[]) => Promise<ActResult>;
}) {
  const zone = useZone();
  const now = new Date(nowIso);
  const [p, setP] = useQueryStates(
    {
      status: parseAsStringLiteral(FILTER_KEYS).withDefault("all"),
      by: parseAsStringLiteral(VIEWS).withDefault("person"),
      q: parseAsString,
    },
    { history: "replace" },
  );
  const router = useRouter();
  const approveRef = useRef<HTMLFormElement>(null);
  const answerRef = useRef<HTMLTextAreaElement>(null);
  const names = new Map(Object.entries(roster));
  const [made, setMade] = useState<MadeLink | null>(null);
  const emailOn = useEmailOn();
  const [relinking, startRelink] = useTransition();
  // A viewer reads the questions and answers; approving, linking and recording are a writer's.
  const canWrite = useCanWrite();

  const filtered = rows.filter((r) => inFilter(r, p.status as SmeFilter, now, live));
  // D-527: a group's head counts every ask of that expert; its rows follow the status filter, and a group with none is not drawn.
  const byPerson = p.by === "person";
  const experts = groupByExpert(rows, now, live);
  const groups = byPerson
    ? experts
        .map((g) => ({ ...g, rows: g.rows.filter((r) => filtered.includes(r)) }))
        .filter((g) => g.rows.length > 0)
    : [];
  // j and k walk the rows in the order they are drawn.
  const shown = byPerson ? groups.flatMap((g) => g.rows) : filtered;
  const line = askLine(experts);
  // Signet Lite B6: every question waiting for approval for one person, as the list orders them.
  const waitingFor = (person_id: string) => rows.filter((r) => r.status === "pending_dispatch_approval" && r.person?.id === person_id).map((r) => ({ id: r.id, subject: r.subject, due_at: r.due_at }));
  const open = shown.find((r) => r.id === p.q) ?? shown[0] ?? null;
  // D-358: which of the question's own changes is open from More, for which question, so it closes when another opens.
  const [headEditOf, setHeadEditOf] = useState<{ id: string; what: "due" | "expert" } | null>(null);
  const headEdit = open && headEditOf?.id === open.id ? headEditOf.what : null;
  const setHeadEditFor = (what: "due" | "expert" | null) => setHeadEditOf(what && open ? { id: open.id, what } : null);
  // An editor picked from More takes focus itself; the menu does not hand it back to the More button.
  const editPicked = useRef(false);
  const menuFocus = () => {
    const back = !editPicked.current;
    editPicked.current = false;
    return back;
  };
  // Leaving the question closes its editor, so coming back does not reopen it (state adjusted while rendering, not in an effect).
  const [editSeenFor, setEditSeenFor] = useState(open?.id);
  if (editSeenFor !== open?.id) {
    setEditSeenFor(open?.id);
    if (headEditOf && headEditOf.id !== open?.id) setHeadEditOf(null);
  }
  const stillOpen = !!open && !open.answer && open.status !== "answered" && open.status !== "withdrawn";
  // D-300: a question waiting for approval picks its due on Approve.
  const canChangeDue = !!setDue && stillOpen && open?.status !== "pending_dispatch_approval";
  const canChangeExpert = !!expert && stillOpen;
  const counts = Object.fromEntries(
    SME_FILTERS.map((f) => [
      f.key,
      rows.filter((r) => inFilter(r, f.key, now, live)).length,
    ]),
  );

  const tracks = SME_FILTERS.filter((f) => f.key === "all" || f.key === p.status || (counts[f.key] > 0 && counts[f.key] < rows.length));

  const move = (d: 1 | -1) => {
    if (!shown.length) return;
    const at = open ? shown.findIndex((r) => r.id === open.id) : -1;
    const next = shown[Math.min(shown.length - 1, Math.max(0, at + d))];
    void setP({ q: next.id });
    document
      .querySelector(`[data-row="${next.id}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };
  const approveNow = () =>
    approveRef.current
      ?.querySelector<HTMLButtonElement>("button[type=submit]")
      ?.focus();
  const answerNow = () => answerRef.current?.focus();

  usePaletteActs(
    open
      ? [
          {
            id: "sme.copy",
            label: "Copy subject and body",
            shortcut: "C",
            run: () => void copyQuestion(open),
          },
          ...(canWrite && open.status === "pending_dispatch_approval"
            ? [
                {
                  id: "sme.approve",
                  label: "Approve and make link",
                  shortcut: "A",
                  run: approveNow,
                },
              ]
            : []),
          ...(canWrite &&
          !open.answer &&
          open.status !== "pending_dispatch_approval"
            ? [
                {
                  id: "sme.answer",
                  label: "Record answer",
                  shortcut: "R",
                  run: answerNow,
                },
              ]
            : []),
        ]
      : [],
  );

  useKeys(
    [
      { keys: "j", moves: true, label: "Next question", run: () => move(1) },
      { keys: "k", moves: true, label: "Previous question", run: () => move(-1) },
      {
        keys: "enter",
        moves: true,
        label: "Go to the open question",
        run: (e) => {
          if (!open || (e.target as HTMLElement | null)?.closest?.("button,a"))
            return false;
          document.getElementById("sme-detail")?.focus();
        },
      },
      {
        keys: "c",
        label: "Copy subject and body",
        enabled: !!open,
        run: () => void (open && copyQuestion(open)),
      },
      {
        keys: "a",
        label: "Approve and make link",
        enabled: canWrite && open?.status === "pending_dispatch_approval",
        run: approveNow,
      },
      {
        keys: "r",
        label: "Record answer",
        enabled: canWrite && !!open && !open.answer,
        run: answerNow,
      },
      {
        keys: "p",
        moves: true,
        label: "Go to review packets",
        run: () => router.push(`/rfps/${rfpId}/review?view=packets`),
      },
    ],
    { group: "Expert questions" },
  );

  const questionRow = (r: SmeRow, withPerson: boolean) => {
    const on = r.id === open?.id;
    return (
      <li key={r.id} data-row={r.id}>
        <button
          type="button"
          aria-current={on || undefined}
          onClick={() => void setP({ q: r.id })}
          className={cn(
            "flex w-full flex-col gap-0.5 border-b border-border px-(--gutter) py-2 text-left text-table outline-none hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2",
            on && "row-selected hover:bg-surface-selected",
          )}
        >
          <span className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate">
              {r.subject}
            </span>
            <RowState row={r} now={now} live={live} />
          </span>
          <span className="truncate text-meta text-muted-foreground">
            {r.requirement_label && <><ReqLabel>{r.requirement_label}</ReqLabel>{" · "}</>}
            {[withPerson ? (r.person?.name ?? "No owner") : null, r.due_at ? `due ${monthDay(r.due_at, zone)}` : null].filter(Boolean).join(" · ")}
          </span>
        </button>
      </li>
    );
  };

  const empty = SME_FILTERS.find((f) => f.key === p.status)?.empty ?? "";

  return (
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      {rows.length === 0 && !canWrite ? (
        <p className="px-6 py-8 text-body text-muted-foreground">
          No expert questions on this RFP.
        </p>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-start gap-3 px-6 py-8">
          <p className="text-body text-muted-foreground">
            No expert questions on this RFP. Draft one from an answer&rsquo;s open
            questions in{" "}
            <TextLink inline href={`/rfps/${rfpId}/drafting`}>
              Answers
            </TextLink>
            {toolbar ? ", or ask one here." : "."}
          </p>
          {toolbar}
        </div>
      ) : (
        // DESIGN.md "Workbench": the one list-and-detail layout, the list above the question when narrow.
        <Workbench
          narrow="stack"
          listLabel="Expert questions"
          detailLabel={open?.subject}
          list={
          <>
            {/* Rule 16: the list's own toolbar, its status track then Ask an expert at the inline end. Rule 7: a filter that
                counts the same rows as All, or no rows, is not drawn; with no track the count holds the row, so the act never stands alone. */}
            {(tracks.length > 1 || toolbar) && (
              <ListToolbar
                className="shrink-0 px-(--gutter) py-2 [--bar-gutter:var(--gutter)]"
                filters={
                  tracks.length > 1 ? (
                    <Segmented
                      label="Status"
                      value={p.status}
                      onValueChange={(status) => void setP({ status, q: null })}
                      options={tracks.map((f) => ({
                        value: f.key,
                        label: f.label,
                        count: counts[f.key],
                      }))}
                    />
                  ) : (
                    // D-581: with no track, the page line is the toolbar's count, said once.
                    <span className={ROLE.count}>{line}</span>
                  )
                }
                acts={toolbar}
              />
            )}
            {/* D-527: the page line, and how the list is drawn: by person (the default) or in the RFP's order. */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border px-(--gutter) py-1.5">
              {(tracks.length > 1 || !toolbar) && <p className="text-meta text-muted-foreground">{line}</p>}
              {/* D-373: this row can grow, so on a touch screen the choice is 44 px tall itself (layout.md › Hit areas). */}
              <div className="pointer-coarse:[&_button]:h-11">
                <Segmented
                  label="Group"
                  value={p.by}
                  onValueChange={(by) => void setP({ by, q: null })}
                  options={[
                    { value: "person", label: "By person" },
                    { value: "document", label: "By document" },
                  ]}
                />
              </div>
            </div>
            {/* D-332: said once for the list, never per row, and only once the deadline has gone by. */}
            {!live && rows.some((r) => r.status === "awaiting_response" || r.status === "overdue" || r.status === "approved_for_dispatch") && (
              <p className="shrink-0 border-t border-border px-(--gutter) py-2 text-meta text-pretty text-muted-foreground">
                The RFP&rsquo;s deadline has passed, so the open questions no longer stop any work.
              </p>
            )}
            <ul
              aria-label="Expert questions"
              className="min-h-0 flex-1 overflow-y-auto border-t border-border"
            >
              {shown.length === 0 && (
                <li className="px-(--gutter) py-6 text-table text-muted-foreground">
                  {empty}{" "}
                  <button
                    type="button"
                    onClick={() => void setP({ status: "all", q: null })}
                    className={LINK_INLINE}
                  >
                    Show all
                  </button>
                </li>
              )}
              {byPerson
                ? groups.map((g) => (
                    <li key={g.id ?? "none"} aria-label={g.name}>
                      <div className="flex items-baseline gap-2 border-b border-border bg-surface-subtle px-(--gutter) py-1.5">
                        <span className="min-w-0 flex-1 truncate text-meta font-semibold">
                          {g.name}
                          {g.department && <span className="font-normal text-muted-foreground"> · {g.department}</span>}
                        </span>
                        {/* D-581: the page line already says the count with one person asked, and "0 of 1" says no more than the row's own status. */}
                        {g.id && experts.length > 1 && g.asks > 1 && (
                          <span className="shrink-0 text-meta text-muted-foreground tabular-nums">
                            {g.answered} of {g.asks} answered
                          </span>
                        )}
                      </div>
                      <ul>{g.rows.map((r) => questionRow(r, false))}</ul>
                    </li>
                  ))
                : shown.map((r) => questionRow(r, true))}
            </ul>
          </>
          }
        >
          {open && (
            <article
              id="sme-detail"
              tabIndex={-1}
              aria-labelledby="sme-subject"
              className="min-h-0 flex-1 overflow-y-auto px-(--gutter) pt-5 pb-8 outline-none @max-3xl/bench:flex-none @max-3xl/bench:overflow-visible"
            >
              <div className="flex max-w-3xl flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                  {/* D-358 (W-28): one primary per region. Record answer is the detail's; the question's own changes (copy it,
                      a new due day, another expert) sit in More on the head, so no section holds more than one secondary. */}
                  <WorkbenchHead
                    id="sme-subject"
                    title={open.subject}
                    aside={
                      <MoreMenu finalFocus={menuFocus}>
                        <DropdownMenuItem onClick={() => void copyQuestion(open)}>
                          Copy subject and body <DropdownMenuShortcut>C</DropdownMenuShortcut>
                        </DropdownMenuItem>
                        {canChangeDue && <DropdownMenuItem onClick={() => {
                              editPicked.current = true;
                              setHeadEditFor("due");
                            }}>Change due date</DropdownMenuItem>}
                        {canChangeExpert && <DropdownMenuItem onClick={() => {
                              editPicked.current = true;
                              setHeadEditFor("expert");
                            }}>Change expert</DropdownMenuItem>}
                      </MoreMenu>
                    }
                  />
                  <div className="flex flex-wrap items-center gap-2 text-table text-muted-foreground">
                    {isOverdue(open, now, live) ? (
                      <LateMark size="sm" words={lateFor(open, now)} />
                    ) : (
                      <StatePill
                        mine={open.status === "pending_dispatch_approval"}
                      >
                        {open.status === "overdue" ? "Open" : statusWord(open)}
                      </StatePill>
                    )}
                    {isOverdue(open, now, live) && open.due_at ? (
                      <span>Due {monthDay(open.due_at, zone)}</span>
                    ) : open.answer?.at ? (
                      <span>
                        Answered {formatDateTime(open.answer.at, zone)}
                      </span>
                    ) : open.due_at ? (
                      <span>Due by {dueWords(open.due_at, zone)}</span>
                    ) : (
                      <span>No due date yet.</span>
                    )}
                    {canChangeDue && headEdit === "due" && (
                      <DueEditor
                        key={`due-${open.id}`}
                        rfpId={rfpId}
                        row={open}
                        now={now}
                        setDue={setDue!}
                        onDone={() => setHeadEditFor(null)}
                      />
                    )}
                    {canChangeExpert && headEdit === "expert" && (
                      <ExpertEditor
                        key={`expert-${open.id}`}
                        rfpId={rfpId}
                        row={open}
                        change={expert!}
                        onDone={() => setHeadEditFor(null)}
                      />
                    )}
                  </div>
                  <p className="text-table">
                    {open.person ? (
                      <>
                        To <b className="font-semibold">{open.person.name}</b>
                        {open.person.title || open.person.department ? (
                          <span className="text-muted-foreground">
                            , {open.person.title ?? open.person.department}
                          </span>
                        ) : null}
                        <span className="text-muted-foreground">
                          {" "}
                          · {label(open.domain)}
                          {open.routing === "fallback"
                            ? " (not the domain's primary owner)"
                            : ""}
                        </span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">
                        To: no owner saved for {label(open.domain)}. Pick
                        someone before approving.
                      </span>
                    )}
                    {open.requirement_id && (
                      <span className="text-muted-foreground">
                        {" "}
                        · On {open.requirement_label ?? "its requirement"}
                        {open.response_version ? `, version ${open.response_version}` : ""}{" "}
                        <TextLink inline href={`/rfps/${rfpId}/drafting?requirement=${open.requirement_id}`}>
                          Open answer
                        </TextLink>
                      </span>
                    )}
                  </p>
                  {open.alternate &&
                    !open.answer &&
                    (isOverdue(open, now, live) || awayNow(open, now)) && (
                      <p className="text-table text-muted-foreground">
                        {awayNow(open, now)
                          ? `${open.person!.name} is away until ${monthDay(`${open.person!.away_until!}T12:00:00Z`, zone)}. `
                          : "No answer yet. "}
                        {open.alternate.role === "backup"
                          ? "Their backup"
                          : "The subject owner"}{" "}
                        is{" "}
                        <span className="text-foreground">
                          {open.alternate.name}
                        </span>
                        {[open.alternate.phone, open.alternate.email].filter(
                          Boolean,
                        ).length
                          ? `, ${[open.alternate.phone, open.alternate.email].filter(Boolean).join(", ")}`
                          : ""}
                        .
                      </p>
                    )}
                </div>

                <WorkbenchSection
                  id="sme-body-h"
                  title="Question"
                  className="items-start gap-3"
                >
                  {reword &&
                  !open.answer &&
                  open.status !== "answered" &&
                  open.status !== "withdrawn" ? (
                    <WordsEditor
                      key={open.id}
                      rfpId={rfpId}
                      row={open}
                      reword={reword}
                    />
                  ) : (
                    <p className="text-body whitespace-pre-wrap text-pretty">
                      {open.body}
                    </p>
                  )}
                </WorkbenchSection>

                {/* D-358 (W-27): the act the person came for comes straight after the question. Statements and Dispatch,
                    the record of how it was asked, follow it. */}
                {open.status !== "pending_dispatch_approval" &&
                  open.status !== "withdrawn" && (
                    <WorkbenchSection id="sme-answer-h" title="Their answer">
                      {open.fromFile ? (
                        <FileReply rfpId={rfpId} row={open} names={names} at={open.answer?.at ? formatDateTime(open.answer.at, zone) : null} />
                      ) : open.answer ? (
                        <>
                          {open.statements?.items.length ? (
                            <StatementsAnswer row={open} first={open.person ? firstName(open.person.name) : "The expert"} />
                          ) : (
                            <p className="font-reading text-reading whitespace-pre-wrap text-pretty">
                              {open.answer.text}
                            </p>
                          )}
                          <p className="text-meta text-muted-foreground">
                            Recorded by {actorName(open.answer.by, names)}
                            {open.answer.at
                              ? `, ${formatDateTime(open.answer.at, zone)}`
                              : ""}
                          </p>
                          {open.answer.note && (
                            <p
                              className={cn(
                                "text-table text-pretty",
                                open.answer.note.tone === "contradicts"
                                  ? "text-gov-contradicts"
                                  : "text-gov-unverified",
                              )}
                            >
                              {open.answer.note.text}
                            </p>
                          )}
                        </>
                      ) : !canWrite ? (
                        <WhoCan
                          action="app/rfps/[rfp_id]/review/actions.ts recordQuestionAnswer"
                          lead="No answer yet."
                          act="record one"
                        />
                      ) : (
                        <RecordAnswer
                          key={open.id}
                          rfpId={rfpId}
                          row={open}
                          actorName={actor}
                          record={record}
                          focusRef={answerRef}
                          names={names}
                        />
                      )}
                    </WorkbenchSection>
                  )}
                {open.statements && !open.answer && open.statements.changeable && (statements || open.statements.items.length > 0) && (
                  <WorkbenchSection id="sme-statements-h" title={`Statements for ${open.person ? firstName(open.person.name) : "the expert"} to check`}>
                    {statements ? (
                      <ExpertStatements key={`st-${open.id}`} rfpId={rfpId} row={open} first={open.person ? firstName(open.person.name) : "the expert"} set={statements} names={names} />
                    ) : (
                      <CheckedStatements rows={open.statements.items} />
                    )}
                  </WorkbenchSection>
                )}

                <WorkbenchSection id="sme-dispatch-h" title="Dispatch">
                  {open.dispatch ? (
                    <>
                      <p className="flex flex-wrap items-center gap-2 text-table">
                        <GovernanceChip
                          family="neutral"
                          icon="user-check"
                          label="Dispatch approved by"
                          by={actorName(open.dispatch.by, names)}
                        />
                        <span className="text-muted-foreground">
                          {formatDateTime(open.dispatch.at, zone)}.
                          {emailOn ? "" : " You send it from your own email."}
                        </span>
                      </p>
                      {made?.id === open.id ? (
                        <LinkBox
                          path={made.path}
                          expiresAt={made.expires_at}
                          who={
                            open.person ? firstName(open.person.name) : "them"
                          }
                          emailedTo={made.emailed_to}
                          desk
                        />
                      ) : (
                        canWrite &&
                        !open.answer &&
                        open.person && (
                          <div>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              pending={relinking}
                              onClick={() =>
                                startRelink(async () => {
                                  const fd = new FormData();
                                  fd.set("sme_question_id", open.id);
                                  const r = await approve(rfpId, fd);
                                  if (!r.ok) return void toast.error(r.message);
                                  if (r.path)
                                    setMade({
                                      id: open.id,
                                      path: r.path,
                                      expires_at: r.expires_at,
                                      emailed_to: r.emailed_to,
                                    });
                                  else toast.success(r.message);
                                  router.refresh();
                                })
                              }
                            >
                              {open.link.on
                                ? "Make a new link"
                                : open.link.has
                                  ? `Put it on ${firstName(open.person.name)}\u2019s link`
                                  : `Make a link for ${firstName(open.person.name)}`}
                            </Button>
                            {open.link.on && (
                              <p className="mt-1 text-meta text-muted-foreground">
                                It is on {firstName(open.person.name)}
                                &rsquo;s expert link. A new link replaces
                                the one they have, which stops working for every RFP, so
                                you would send them the new one.
                              </p>
                            )}
                          </div>
                        )
                      )}
                    </>
                  ) : open.status === "pending_dispatch_approval" &&
                    !canWrite ? (
                    <WhoCan
                      action="app/rfps/[rfp_id]/review/actions.ts approveQuestionDispatch"
                      lead="Waiting for approval to send."
                      act="approve sending it"
                    />
                  ) : open.status === "pending_dispatch_approval" ? (
                    <div className="flex flex-col gap-4">
                    {sendAll && open.person && waitingFor(open.person.id).length > 1 && (
                      <SendToExpert
                        key={`all-${open.person.id}`}
                        rfpId={rfpId}
                        person={open.person}
                        emails={emailOn && !open.link.has}
                        hasLink={open.link.has}
                        questions={waitingFor(open.person.id)}
                        send={sendAll}
                        onLink={(l) => {
                          // The new link shows once, on this question, so it stays the open one as the list reorders.
                          setMade({ id: open.id, ...l });
                          void setP({ q: open.id });
                        }}
                      />
                    )}
                    <ApproveDispatch
                      key={open.id}
                      rfpId={rfpId}
                      row={open}
                      actorName={actor}
                      approve={approve}
                      focusRef={approveRef}
                      onLink={setMade}
                      quiet={!!sendAll && !!open.person && waitingFor(open.person.id).length > 1}
                    />
                    </div>
                  ) : (
                    <p className="text-table text-muted-foreground">
                      No dispatch approval on the record.
                    </p>
                  )}
                </WorkbenchSection>

              </div>
            </article>
          )}
        </Workbench>
      )}
    </div>
  );
}

/**
 * D-337. A reply the expert sent with files: their own words, then "Files sent with this answer",
 * each file once with Download and the lines Signet found in it under its name, so a writer never
 * takes Signet's reading for the expert's words. D-337b1: a gate's supporting files sit in the same
 * list, kept and never read.
 */
function FileReply({ rfpId, row, at, names }: { rfpId: string; row: SmeRow; at: string | null; names?: Map<string, string> }) {
  const f = row.fromFile!;
  const canWrite = useCanWrite();
  const read = f.files.some((x) => !x.kept);
  const byWriter = f.by === "writer";
  return (
    <div className="flex flex-col gap-3">
      {byWriter ? (
        // D-337b2: a writer recorded it from a file the expert emailed: the recorded words are the writer's record.
        <section aria-labelledby="sme-their-words-h" className="flex flex-col gap-1">
          <h3 id="sme-their-words-h" className="text-table font-semibold">Recorded answer</h3>
          <p className="font-reading text-reading whitespace-pre-wrap text-pretty">{row.answer?.text}</p>
        </section>
      ) : (
        <section aria-labelledby="sme-their-words-h" className="flex flex-col gap-1">
          <h3 id="sme-their-words-h" className="text-table font-semibold">Their words</h3>
          {f.typed ? (
            <p className="font-reading text-reading whitespace-pre-wrap text-pretty">{f.typed}</p>
          ) : (
            <p className="text-body text-muted-foreground">They typed nothing.</p>
          )}
        </section>
      )}
      <section aria-labelledby="sme-file-lines-h" className="flex flex-col gap-2">
        <h3 id="sme-file-lines-h" className="text-table font-semibold">Files sent with this answer</h3>
        {read && <p className="text-table text-pretty text-muted-foreground">Lines under a file are Signet&rsquo;s reading of it. They are not the expert&rsquo;s words.</p>}
        <ul className="flex flex-col gap-3">
          {f.files.map((file) => (
            <li key={file.id} className="flex flex-col gap-2">
              <p className="text-table text-pretty">
                <span className="break-words">{file.name}</span>
                {" · "}
                <a href={`/rfps/${rfpId}/expert-files/${file.id}`} download className={LINK_INLINE}>
                  Download<span className="sr-only"> {file.name}</span>
                </a>
              </p>
              <p className="text-meta text-muted-foreground">{file.added_by ? `Added by ${actorName(file.added_by, names)}` : "Sent on the expert link"}</p>
              {file.kept ? (
                <p className="text-table text-muted-foreground">Saved, not read by Signet.</p>
              ) : file.lines.length ? (
                <ul className="flex flex-col gap-2 pl-4">
                  {file.lines.map((l, i) => (
                    <li key={i} className="flex flex-col gap-0.5">
                      <span className="text-table text-muted-foreground">{l.where}:</span>
                      <q className="font-reading text-reading text-pretty">{l.text}</q>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-table text-muted-foreground">Signet found no lines for this question in this file. Open the file to read it.</p>
              )}
              {canWrite && file.copy && <ExpertCopy rfpId={rfpId} fileId={file.id} fileName={file.name} copy={file.copy} />}
            </li>
          ))}
        </ul>
      </section>
      <p className="text-meta text-muted-foreground">
        {byWriter
          ? `Recorded by ${actorName(row.answer?.by ?? null, names)} from a file ${row.person?.name ?? "the expert"} sent${at ? `, ${at}` : ""}`
          : `Sent by ${row.person?.name ?? "the expert"} on the expert link${at ? `, ${at}` : ""}`}
      </p>
    </div>
  );
}
