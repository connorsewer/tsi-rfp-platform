"use client";

import { ClockAlert, Copy } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { typingIn } from "@/components/library/keys";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { usePaletteActs } from "@/components/shell/palette-context";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { ActFooter, FIELD_LABEL, HELP, submitOnModEnter, useActSubmit, type ActResult } from "@/components/tsi/human-act";
import { PendingApproval } from "@/components/tsi/pending-approval";
import { StatePill } from "@/components/tsi/state-pill";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { SME_FILTERS, inFilter, isOverdue, type SmeFilter, type SmeRow } from "@/lib/review/sme-view";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { LinkBox } from "./link-box";

const FILTER_KEYS = SME_FILTERS.map((f) => f.key);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

function statusWord(r: SmeRow, now: Date): string {
  if (isOverdue(r, now)) return "Overdue";
  if (r.status === "pending_dispatch_approval") return "Needs approval";
  return label(r.status);
}

async function copyQuestion(r: SmeRow) {
  try {
    await navigator.clipboard.writeText(`${r.subject}\n\n${r.body}`);
    toast("Copied. Send it from your own mail.");
  } catch {
    toast.error("The browser blocked the copy. Select the text and copy it by hand.");
  }
}

/** "Danielle (Dani) Smathers" goes by Dani. */
const firstName = (name: string) => /\(([^)]+)\)/.exec(name)?.[1].trim().split(/\s+/)[0] ?? name.trim().split(/\s+/)[0];

export type MadeLink = { id: string; path: string; expires_at?: string };

export function ApproveDispatch({
  rfpId,
  row,
  actorName: actor,
  approve,
  focusRef,
  onLink,
}: {
  rfpId: string;
  row: SmeRow;
  actorName: string;
  approve: (rfp_id: string, fd: FormData) => Promise<ActResult>;
  focusRef?: React.RefObject<HTMLFormElement | null>;
  /** Audit E-01: approving makes the expert's link, shown once. */
  onLink?: (link: MadeLink) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [who, setWho] = useState("");
  const pickId = useId();
  const { pending, run } = useActSubmit(rfpId, approve, (r) => r.path && onLink?.({ id: row.id, path: r.path, expires_at: r.expires_at }));
  // Audit E-06: nobody on file for this subject area, so the approver picks who to ask right here.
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
        run(fd, setError);
      }}
    >
      {!row.person && row.candidates && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={pickId} className={FIELD_LABEL}>
            Who should answer? Nobody owns {label(row.domain).toLowerCase()} yet.
          </label>
          <select
            id={pickId}
            value={who}
            onChange={(e) => setWho(e.target.value)}
            className="h-(--control-h) rounded-sm border border-border-strong bg-surface px-2 text-[13px] focus-visible:outline-2 focus-visible:outline-focus"
          >
            <option value="" disabled>
              Choose a person
            </option>
            {row.candidates.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.department ? ` · ${p.department}` : ""}
              </option>
            ))}
          </select>
        </div>
      )}
      <p className={HELP}>
        Approving starts the 3-day clock (<PendingApproval approver="Nikki Parker" href="/policy#sme.default_question_due_days" className="align-baseline" />
        ) and makes a link {row.person ? firstName(row.person.name) : "they"} can answer from on any device. It doesn&rsquo;t send anything: you paste the link.
      </p>
      <ActFooter act="Approve and make link" actorName={actor} pending={pending} missing={missing} error={error} />
    </form>
  );
}

export function RecordAnswer({ rfpId, row, actorName: actor, record, focusRef }: { rfpId: string; row: SmeRow; actorName: string; record: (rfp_id: string, fd: FormData) => Promise<ActResult>; focusRef?: React.RefObject<HTMLTextAreaElement | null> }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const { pending, run } = useActSubmit(rfpId, record, () => setText(""));
  const missing = text.trim() ? null : "Paste what they said.";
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
        run(fd, setError);
      }}
    >
      <label htmlFor={id} className={FIELD_LABEL}>
        Or paste what they said
      </label>
      <Textarea ref={focusRef} id={id} value={text} onChange={(e) => setText(e.target.value)} className="min-h-20" placeholder="Their answer, as they gave it" />
      <p className={HELP}>Recording an answer doesn&rsquo;t approve the linked answer. Approval stays in Answers.</p>
      <ActFooter act="Record answer" actorName={actor} pending={pending} missing={missing} error={error} />
    </form>
  );
}

/**
 * write-sme.md Questions view (WO-UI-25): every SME question on the RFP in one list,
 * the open one in the detail with its routing, the answer it hangs off, the body to
 * copy, and the two acts. Nothing here sends anything (rule 8).
 */
/** D-022. The person asked is away today. */
const awayNow = (r: SmeRow, now: Date) => !!r.person?.away_until && r.person.away_until >= now.toISOString().slice(0, 10);

export function SmeQuestions({
  rfpId,
  rows,
  nowIso,
  roster,
  actorName: actor = "Nikki Parker",
  approve,
  record,
  toolbar,
}: {
  rfpId: string;
  rows: SmeRow[];
  nowIso: string;
  roster: Record<string, string>;
  actorName?: string;
  approve: (rfp_id: string, fd: FormData) => Promise<ActResult>;
  record: (rfp_id: string, fd: FormData) => Promise<ActResult>;
  toolbar: React.ReactNode;
}) {
  const now = new Date(nowIso);
  const [p, setP] = useQueryStates({ status: parseAsStringLiteral(FILTER_KEYS).withDefault("all"), q: parseAsString }, { history: "replace" });
  const router = useRouter();
  const approveRef = useRef<HTMLFormElement>(null);
  const answerRef = useRef<HTMLTextAreaElement>(null);
  const names = new Map(Object.entries(roster));
  const [made, setMade] = useState<MadeLink | null>(null);
  const [relinking, startRelink] = useTransition();

  const shown = rows.filter((r) => inFilter(r, p.status as SmeFilter, now));
  const open = shown.find((r) => r.id === p.q) ?? shown[0] ?? null;
  const counts = Object.fromEntries(SME_FILTERS.map((f) => [f.key, rows.filter((r) => inFilter(r, f.key, now)).length]));

  const move = (d: 1 | -1) => {
    if (!shown.length) return;
    const at = open ? shown.findIndex((r) => r.id === open.id) : -1;
    const next = shown[Math.min(shown.length - 1, Math.max(0, at + d))];
    void setP({ q: next.id });
    document.querySelector(`[data-row="${next.id}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const approveNow = () => approveRef.current?.querySelector<HTMLButtonElement>("button[type=submit]")?.focus();
  const answerNow = () => answerRef.current?.focus();

  usePaletteActs(
    open
      ? [
          { id: "sme.copy", label: "Copy subject and body", shortcut: "C", run: () => void copyQuestion(open) },
          ...(open.status === "pending_dispatch_approval" ? [{ id: "sme.approve", label: "Approve dispatch", shortcut: "A", run: approveNow }] : []),
          ...(!open.answer && open.status !== "pending_dispatch_approval" ? [{ id: "sme.answer", label: "Record answer", shortcut: "R", run: answerNow }] : []),
        ]
      : [],
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typingIn(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "j" || k === "k") {
        e.preventDefault();
        move(k === "j" ? 1 : -1);
      } else if (k === "enter" && open && !(e.target as HTMLElement | null)?.closest?.("button,a")) {
        e.preventDefault();
        document.getElementById("sme-detail")?.focus();
      } else if (k === "c" && open) {
        e.preventDefault();
        void copyQuestion(open);
      } else if (k === "a" && open?.status === "pending_dispatch_approval") {
        e.preventDefault();
        approveNow();
      } else if (k === "r" && open && !open.answer) {
        e.preventDefault();
        answerNow();
      } else if (k === "p") {
        e.preventDefault();
        router.push(`/rfps/${rfpId}/review?view=packets`);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const empty = SME_FILTERS.find((f) => f.key === p.status)?.empty ?? "";

  return (
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-6 pt-4 pb-3">{toolbar}</div>
      {rows.length === 0 ? (
        <p className="px-6 py-8 text-[13px] text-muted-foreground">
          No SME questions on this RFP. Draft one from an answer&rsquo;s open questions in{" "}
          <Link href={`/rfps/${rfpId}/drafting`} className="text-link underline underline-offset-2">
            Answers
          </Link>
          .
        </p>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col @min-[860px]:flex-row">
          <div className="flex min-h-0 shrink-0 flex-col border-border @min-[860px]:w-[360px] @min-[860px]:border-r">
            <div role="tablist" aria-label="Status" className="flex shrink-0 gap-0.5 overflow-x-auto px-3 py-2">
              {SME_FILTERS.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  role="tab"
                  aria-selected={p.status === f.key}
                  onClick={() => void setP({ status: f.key, q: null })}
                  className={cn(
                    "inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-xs outline-offset-1 focus-visible:outline-2 focus-visible:outline-focus",
                    p.status === f.key ? "bg-surface-selected font-medium text-foreground" : "text-muted-foreground hover:bg-surface-hover",
                  )}
                >
                  {f.label}
                  <span className="text-tertiary tabular-nums">{counts[f.key]}</span>
                </button>
              ))}
            </div>
            <ul aria-label="SME questions" className="min-h-0 flex-1 overflow-y-auto border-t border-border">
              {shown.length === 0 && (
                <li className="px-4 py-6 text-[13px] text-muted-foreground">
                  {empty}{" "}
                  <button type="button" onClick={() => void setP({ status: "all", q: null })} className="text-link underline underline-offset-2">
                    Show all
                  </button>
                </li>
              )}
              {shown.map((r) => {
                const on = r.id === open?.id;
                return (
                  <li key={r.id} data-row={r.id}>
                    <button
                      type="button"
                      aria-current={on || undefined}
                      onClick={() => void setP({ q: r.id })}
                      className={cn(
                        "flex w-full flex-col gap-0.5 border-b border-border px-4 py-2 text-left text-[13px] outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus",
                        on ? "bg-surface-selected shadow-[inset_2px_0_0_var(--activity)]" : "hover:bg-surface-hover",
                      )}
                    >
                      <span className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate font-medium">{r.subject}</span>
                        <StatePill mine={r.status === "pending_dispatch_approval"}>{statusWord(r, now)}</StatePill>
                      </span>
                      <span className="truncate text-xs text-muted-foreground">
                        {[r.requirement_label, r.person?.name ?? "No owner", r.due_at ? `due ${day(r.due_at)}` : null].filter(Boolean).join(" · ")}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          {open && (
            <article id="sme-detail" tabIndex={-1} aria-labelledby="sme-subject" className="min-h-0 flex-1 overflow-y-auto px-6 py-4 outline-none">
              <div className="flex max-w-[68ch] flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                  <h2 id="sme-subject" className="text-[15px] font-semibold text-balance">
                    {open.subject}
                  </h2>
                  <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
                    <StatePill mine={open.status === "pending_dispatch_approval"}>{statusWord(open, now)}</StatePill>
                    {isOverdue(open, now) && open.due_at ? (
                      <span className="inline-flex items-center gap-1">
                        <ClockAlert aria-hidden className="size-3.5" />
                        Due {day(open.due_at)}, no answer. The question stays open.
                      </span>
                    ) : open.answer?.at ? (
                      <span>Answered {formatDateTime(open.answer.at)}</span>
                    ) : open.due_at ? (
                      <span>Due {formatDateTime(open.due_at)}</span>
                    ) : (
                      <span>No due date yet. The clock starts at dispatch approval.</span>
                    )}
                  </p>
                  <p className="text-[13px]">
                    {open.person ? (
                      <>
                        To <b className="font-medium">{open.person.name}</b>
                        {open.person.title || open.person.department ? <span className="text-muted-foreground">, {open.person.title ?? open.person.department}</span> : null}
                        <span className="text-muted-foreground">
                          {" "}
                          · {label(open.domain)}
                          {open.routing === "fallback" ? " (not the domain's primary owner)" : ""}
                        </span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">To: no owner on file for {label(open.domain)}. Pick someone before approving.</span>
                    )}
                  </p>
                  {open.alternate && !open.answer && (isOverdue(open, now) || awayNow(open, now)) && (
                    <p className="text-[13px] text-muted-foreground">
                      {awayNow(open, now) ? `${open.person!.name} is away until ${day(`${open.person!.away_until!}T12:00:00Z`)}. ` : "No answer yet. "}
                      {open.alternate.role === "backup" ? "Their backup" : "The subject owner"} is <span className="text-foreground">{open.alternate.name}</span>
                      {[open.alternate.phone, open.alternate.email].filter(Boolean).length ? `, ${[open.alternate.phone, open.alternate.email].filter(Boolean).join(", ")}` : ""}.
                    </p>
                  )}
                  {open.requirement_id && (
                    <p className="text-[13px] text-muted-foreground">
                      On {open.requirement_label ?? "its requirement"}
                      {open.response_version ? `, version ${open.response_version}` : ""}{" "}
                      <Link href={`/rfps/${rfpId}/drafting?requirement=${open.requirement_id}`} className="text-link underline decoration-link/40 underline-offset-2 hover:decoration-link">
                        Open answer
                      </Link>
                    </p>
                  )}
                </div>

                <section aria-label="Question body" className="flex flex-col gap-2 border-t border-border pt-4">
                  <p className="text-[15px] leading-6 whitespace-pre-wrap text-pretty">{open.body}</p>
                  <div>
                    <Button type="button" variant="outline" size="sm" onClick={() => void copyQuestion(open)}>
                      <Copy aria-hidden />
                      Copy subject and body
                      <kbd className="kbd ml-1">C</kbd>
                    </Button>
                  </div>
                </section>

                <section aria-label="Dispatch" className="flex flex-col gap-2 border-t border-border pt-4">
                  {open.dispatch ? (
                    <>
                      <p className="flex flex-wrap items-center gap-2 text-[13px]">
                        <GovernanceChip family="neutral" icon="user-check" label="Dispatch approved" by={actorName(open.dispatch.by, names)} />
                        <span className="text-muted-foreground">{formatDateTime(open.dispatch.at)}. Nothing was sent from this app.</span>
                      </p>
                      {made?.id === open.id ? (
                        <LinkBox path={made.path} expiresAt={made.expires_at} who={open.person ? firstName(open.person.name) : "them"} />
                      ) : (
                        !open.answer &&
                        open.person && (
                          <div>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={relinking}
                              aria-busy={relinking}
                              onClick={() =>
                                startRelink(async () => {
                                  const fd = new FormData();
                                  fd.set("sme_question_id", open.id);
                                  const r = await approve(rfpId, fd);
                                  if (!r.ok || !r.path) return void toast.error(r.message);
                                  setMade({ id: open.id, path: r.path, expires_at: r.expires_at });
                                  router.refresh();
                                })
                              }
                            >
                              Make a link for {firstName(open.person.name)}
                            </Button>
                          </div>
                        )
                      )}
                    </>
                  ) : open.status === "pending_dispatch_approval" ? (
                    <ApproveDispatch key={open.id} rfpId={rfpId} row={open} actorName={actor} approve={approve} focusRef={approveRef} onLink={setMade} />
                  ) : (
                    <p className="text-[13px] text-muted-foreground">No dispatch approval on the record.</p>
                  )}
                </section>

                {open.status !== "pending_dispatch_approval" && open.status !== "withdrawn" && (
                  <section aria-label="Their answer" className="flex flex-col gap-2 border-t border-border pt-4">
                    {open.answer ? (
                      <>
                        <h3 className="text-[13px] font-medium">Their answer</h3>
                        <p className="text-[15px] leading-6 whitespace-pre-wrap text-pretty">{open.answer.text}</p>
                        <p className="text-xs text-muted-foreground">
                          Recorded by {actorName(open.answer.by, names)}
                          {open.answer.at ? `, ${formatDateTime(open.answer.at)}` : ""}
                        </p>
                        {open.answer.note && (
                          <p className={cn("text-[13px] text-pretty", open.answer.note.tone === "contradicts" ? "text-gov-contradicts" : "text-gov-unverified")}>{open.answer.note.text}</p>
                        )}
                      </>
                    ) : (
                      <RecordAnswer key={open.id} rfpId={rfpId} row={open} actorName={actor} record={record} focusRef={answerRef} />
                    )}
                  </section>
                )}
              </div>
            </article>
          )}
        </div>
      )}
    </div>
  );
}
