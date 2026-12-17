"use client";

import { count } from "@/lib/format/count";
import { weekdayMonthDay } from "@/lib/format/date";
import { ArrowRight, CircleCheck, FileText } from "lucide-react";
import Link from "@/components/ui/link";
import { useQueryState } from "nuqs";
import { useRef } from "react";
import { label } from "@/components/rfp/labels";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { ChainJob } from "@/lib/chain/status";
import type { RfpBrief } from "@/lib/rfp/brief";
import { cn } from "@/lib/utils";
import { useZone } from "@/components/shell/zone";
import { FormError } from "@/components/tsi/form-error";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { Tip } from "@/components/tsi/tip";
import { TextLink } from "@/components/tsi/text-link";
import { useTeamFeatures } from "@/components/policy/policy-provider";

/** A field a person confirmed: the solid neutral chip with their name, as on Fields. */
const CONFIRMED = encode("extracted_field", "human_confirmed");

function Section({ title, href, more, children }: { title: string; href?: string; more?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-b border-border px-5 py-4 last:border-b-0">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-table font-semibold">{title}</h3>
        {href && (
          <TextLink href={href} className="inline-flex items-center gap-1 text-meta">
            {more}
            <ArrowRight aria-hidden className="size-3" />
          </TextLink>
        )}
      </div>
      {children}
    </section>
  );
}

/**
 * "The RFP": the package, its fields and its requirements, opened
 * from the header on any stage. What needs a person comes first; the rest is a glance, with the
 * full views one click away. `?rfp=1` opens it, so any page can link here.
 */
export function RfpDrawer({
  rfpId,
  brief,
  read,
  record,
  move,
}: {
  rfpId: string;
  brief: RfpBrief;
  read?: ChainJob | null;
  /** D-290: the facts the header's line used to carry, in words: the deadline on both clocks, the deal owner, the decision. */
  record?: Array<{ label: string; value: string; muted?: boolean }>;
  /** D-289: the header's Your move. When nothing on Files, Fields or Requirements needs the person, it is what does. */
  move?: { title: string; href: string } | null;
}) {
  const zone = useZone();
  const team = useTeamFeatures();
  const needs = brief.confirm.length > 0 ? brief.confirm : move ? [{ title: move.title, detail: "", href: move.href }] : [];
  const [param, setParam] = useQueryState("rfp");
  const open = param === "1";
  const root = `/rfps/${rfpId}`;
  const close = () => void setParam(null);
  // Open on the title, not the first link (its ring read as a selection), and
  // hand focus back to "The RFP" on close so Esc doesn't drop it on the page.
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const { requirements: r } = brief;

  return (
    <>
      <Tip text={"The package, its fields, its requirements and the buyer’s Q&A"}><button
        ref={trigger}
        type="button"
        onClick={() => void setParam("1")}
        data-tour="rfp"
        className="inline-flex min-h-6 pointer-coarse:min-h-11 shrink-0 items-center gap-1.5 rounded-xs text-table whitespace-nowrap outline-none hover:text-foreground focus-visible:focus-ring"
      >
        <FileText aria-hidden className="size-3.5 text-muted-foreground" />
        <span className="font-medium text-link">The RFP</span>
        {/* D-198 (DESIGN.md rules 2 and 3): no count, dot or file tally here (E-15); the stage bar's line is the one "your move", and the drawer lists what needs you. */}
      </button></Tip>
      <Sheet open={open} onOpenChange={(o) => (o ? void setParam("1") : close())}>
        <SheetContent
          side="right"
          initialFocus={title}
          finalFocus={trigger}
          className={cn("gap-0 overflow-y-auto p-0 data-[side=right]:data-ending-style:translate-x-2 data-[side=right]:data-starting-style:translate-x-2")}
        >
          <SheetHeader className="border-b border-border px-5 py-4">
            <SheetTitle ref={title} tabIndex={-1} className="outline-none">
              The RFP
            </SheetTitle>
          </SheetHeader>

          <section aria-label="Needs confirming" className="flex flex-col gap-2 border-b border-border px-5 py-4">
            <h3 className="text-table font-semibold">Needs you</h3>
            {needs.length === 0 ? (
              <p className="flex items-center gap-1.5 text-table text-muted-foreground">
                <CircleCheck aria-hidden className="size-3.5" />
                Nothing needs you.
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {needs.map((c) => (
                  <li key={c.href + c.title}>
                    <Link href={c.href} onClick={close} className="group flex flex-col rounded-sm px-2 py-1.5 -mx-2 outline-none hover:bg-muted focus-visible:focus-ring">
                      <span className="flex items-center gap-1.5 text-table font-semibold">
                        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-activity" />
                        {c.title}
                      </span>
                      {c.detail && <span className="pl-3 text-meta text-muted-foreground">{c.detail}</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {record && record.length > 0 && (
            <Section title="On the record" href={`${root}/plan`} more="Who works on it">
              <dl className="grid grid-cols-[minmax(0,9rem)_1fr] gap-x-3 gap-y-1.5 text-table max-sm:grid-cols-1 max-sm:gap-y-0">
                {record.map((r) => (
                  <div key={r.label} className="contents">
                    <dt className="text-muted-foreground max-sm:mt-1.5 max-sm:first:mt-0 max-sm:text-meta">{r.label}</dt>
                    <dd className={cn("min-w-0 break-words tabular-nums", r.muted && "text-muted-foreground")}>{r.value}</dd>
                  </div>
                ))}
              </dl>
            </Section>
          )}

          <Section title="Key facts" href={`${root}/extraction`} more={brief.fieldsOpen ? `All fields · ${brief.fieldsOpen} open` : "All fields"}>
            {/* The read's status comes from the stage bar's line, so the two can't disagree. */}
            {read && (
              read.status === "failed" ? (
                <FormError role="status">{`${read.name} stopped: ${read.message}`}</FormError>
              ) : (
                <p role="status" className="text-table text-activity">
                  {read.message.replace(/\.?$/, ".")}
                </p>
              )
            )}
            {brief.fields.length === 0 ? (
              !read && <p className="text-table text-muted-foreground">{brief.files.length ? "Not read yet." : "Not read yet. Add the RFP’s files first."}</p>
            ) : (
              <dl className="grid grid-cols-[minmax(0,9rem)_1fr] gap-x-3 gap-y-1.5 text-table max-sm:grid-cols-1 max-sm:gap-y-0">
                {brief.fields.map((f) => (
                  <div key={f.label} className="contents">
                    <dt className="text-muted-foreground max-sm:mt-1.5 max-sm:first:mt-0 max-sm:text-meta">{f.label}</dt>
                    {/* A person's confirmation is on screen as the named decision chip; a value as the package states it stays plain. */}
                    <dd className="min-w-0 break-words">
                      {f.value}
                      {f.confirmed && <GovernanceChip family="neutral" label={CONFIRMED.label} icon={CONFIRMED.icon} by={f.confirmedBy ?? undefined} className="ml-1.5 align-middle" />}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </Section>

          <Section title="Requirements" href={`${root}/requirements`} more="All requirements">
            {r.total === 0 ? (
              <p className="text-table text-muted-foreground">None read yet.</p>
            ) : (
              <p className="text-table">
                {count(r.questions, "question")} to answer, {count(r.instructions, "instruction")} to follow
                {r.total > r.questions + r.instructions && `, ${r.total - r.questions - r.instructions} boilerplate`}
                {r.mandatory > 0 && <span className="text-muted-foreground"> · {r.mandatory} mandatory</span>}
              </p>
            )}
          </Section>

          {team && (
          <Section title="Buyer Q&A" href={`${root}/qa`} more="All questions">
            {(() => {
              const q = brief.qa;
              const parts = [q.drafts && `${q.drafts} to send`, q.sent && `${q.sent} waiting on the buyer`, q.answered && `${q.answered} answered`].filter(Boolean);
              const due = q.questions_deadline ? `Questions are due ${weekdayMonthDay(q.questions_deadline, zone)}.` : null;
              return <p className="text-table">{parts.length ? <>{parts.join(" · ")}{due && <span className="text-muted-foreground"> · {due}</span>}</> : <span className="text-muted-foreground">None asked yet.{due && ` ${due}`}</span>}</p>;
            })()}
          </Section>
          )}

          <Section title="Files" href={`${root}/package`} more={brief.attested ? "All files" : "Files and checks"}>
            {brief.files.length === 0 ? (
              <p className="text-table text-muted-foreground">No files yet.</p>
            ) : (
              <ul className="flex flex-col gap-1 text-table">
                {brief.files.slice(0, 8).map((f, i) => (
                  <li key={`${f.name}-${i}`} className="flex min-w-0 items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate" title={f.name}>
                      {f.name}
                    </span>
                    {f.type !== "unknown" && <span className="shrink-0 text-meta text-muted-foreground">{label(f.type)}</span>}
                  </li>
                ))}
                {brief.files.length > 8 && <li className="text-meta text-muted-foreground">and {brief.files.length - 8} more</li>}
              </ul>
            )}
            {!brief.attested && <p className="text-meta text-muted-foreground">Triage checks not recorded yet.</p>}
          </Section>

          {/* D-138: what the CRM record adds that the app doesn't keep as fields. */}
          {brief.crm.length > 0 && (
            <Section title="From the CRM">
              <dl className="grid grid-cols-[minmax(0,9rem)_1fr] gap-x-3 gap-y-1.5 text-table max-sm:grid-cols-1 max-sm:gap-y-0">
                {brief.crm.map((f) => (
                  <div key={f.label} className="contents">
                    <dt className="text-muted-foreground max-sm:mt-1.5 max-sm:first:mt-0 max-sm:text-meta">{f.label}</dt>
                    <dd className="min-w-0 break-words text-pretty">
                      {f.href ? (
                        <TextLink href={f.href} target="_blank" rel="noopener noreferrer">
                          {f.value}
                        </TextLink>
                      ) : (
                        f.value
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </Section>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
