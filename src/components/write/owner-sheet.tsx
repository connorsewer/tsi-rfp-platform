"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { ActFooter, FIELD_LABEL, HELP, submitOnModEnter, useActSubmit, type ActResult } from "@/components/tsi/human-act";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";

export interface OwnerPerson {
  id: string;
  name: string;
  department: string | null;
}

const SELECT = "h-(--control-h) w-full rounded-sm border border-border-strong bg-surface px-2 text-[13px] focus-visible:outline-2 focus-visible:outline-focus";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Write › Answers, list header. Who writes what: the owner count, and a sheet with the two
 * bulk acts (fill from domain owners; give a section or every unassigned question to one
 * person). The per-question picker sits on the selected answer.
 */
export function OwnerSheet({
  rfpId,
  actorName,
  total,
  unassigned,
  sections,
  people,
  assignGroup,
  fill,
  open: openProp,
  onOpenChange,
}: {
  rfpId: string;
  actorName: string;
  total: number;
  unassigned: number;
  /** Sections as the list groups them, with their question counts. */
  sections: Array<{ section: string; count: number }>;
  /** The roster, with the actor first. */
  people: OwnerPerson[];
  assignGroup: (rfp_id: string, formData: FormData) => Promise<ActResult>;
  fill: (rfp_id: string) => Promise<ActResult>;
  /** Audit W-12: opened from the list's menu, the sheet has no row of its own. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const controlled = openProp !== undefined;
  const open = openProp ?? ownOpen;
  const setOpen = onOpenChange ?? setOwnOpen;
  const [group, setGroup] = useState("");
  const [owner, setOwner] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [filling, startFill] = useTransition();
  const router = useRouter();
  const ids = useId();
  const reset = () => {
    setGroup("");
    setOwner("");
    setReason("");
    setError(null);
  };
  const { pending, run } = useActSubmit(rfpId, assignGroup, () => {
    reset();
    setOpen(false);
  });

  const size = group === "unassigned" ? unassigned : (sections.find((s) => `section:${s.section}` === group)?.count ?? 0);
  const missing = !group ? "Choose which questions." : !owner ? "Choose a person." : null;
  const assignedCount = total - unassigned;

  const sheet = (
      <Sheet
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) reset();
        }}
      >
        {!controlled && (
          <SheetTrigger className="shrink-0 text-link underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus">Assign owners</SheetTrigger>
        )}
        <SheetContent side="right" className="w-[440px] max-w-full gap-0 overflow-y-auto p-0">
          <SheetHeader className="border-b border-border px-5 py-4">
            <SheetTitle>Question owners</SheetTitle>
            <SheetDescription className="text-[13px]">
              Who writes each answer. {plural(unassigned, "question")} of {total} {unassigned === 1 ? "has" : "have"} no owner. Each change goes on the record with your name.
            </SheetDescription>
          </SheetHeader>

          <section aria-labelledby={`${ids}-fill`} className="flex flex-col gap-2 border-b border-border px-5 py-4">
            <h3 id={`${ids}-fill`} className="text-[13px] font-semibold">
              Fill from domain owners
            </h3>
            <p className={HELP}>
              Gives each question without an owner to the owner of its domain, read from the question&apos;s category. Questions that already have an owner keep them. A question whose domain has nobody on file stays unassigned.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={unassigned === 0 || filling}
                aria-busy={filling}
                onClick={() =>
                  startFill(async () => {
                    const r = await fill(rfpId);
                    if (!r.ok) {
                      setError(r.message);
                      return;
                    }
                    toast(r.message);
                    router.refresh();
                  })
                }
              >
                {filling && <LoaderCircle aria-hidden className="animate-spin" />}
                Fill {plural(unassigned, "question")} from domain owners
              </Button>
              <span className="text-xs text-muted-foreground">
                Records as <b className="font-medium text-foreground">{actorName}</b>
              </span>
            </div>
          </section>

          <form
            aria-labelledby={`${ids}-group-h`}
            className="flex flex-col gap-4 px-5 py-4"
            onKeyDown={submitOnModEnter}
            onSubmit={(e) => {
              e.preventDefault();
              if (missing || pending) return;
              const fd = new FormData();
              fd.set("group", group);
              fd.set("owner_id", owner);
              fd.set("reason", reason.trim());
              run(fd, setError);
            }}
          >
            <h3 id={`${ids}-group-h`} className="text-[13px] font-semibold">
              Give a group to one person
            </h3>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${ids}-group`} className={FIELD_LABEL}>
                Questions
              </label>
              <select id={`${ids}-group`} value={group} onChange={(e) => setGroup(e.target.value)} className={SELECT}>
                <option value="" disabled>
                  Choose which questions
                </option>
                {unassigned > 0 && <option value="unassigned">Every question without an owner ({unassigned})</option>}
                {sections.map((s) => (
                  <option key={s.section} value={`section:${s.section}`}>
                    {s.section} ({plural(s.count, "question")})
                  </option>
                ))}
              </select>
              {group.startsWith("section:") && <p className={HELP}>Every question in the section, including ones that already have an owner.</p>}
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${ids}-owner`} className={FIELD_LABEL}>
                Owner
              </label>
              <select id={`${ids}-owner`} value={owner} onChange={(e) => setOwner(e.target.value)} className={SELECT}>
                <option value="" disabled>
                  Choose a person
                </option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.department ? `${p.name}, ${p.department}` : p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${ids}-reason`} className={FIELD_LABEL}>
                Why them <span className="font-normal text-muted-foreground">(optional)</span>
              </label>
              <Textarea id={`${ids}-reason`} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className="min-h-14" />
            </div>
            <ActFooter act={size > 0 ? `Assign ${plural(size, "question")}` : "Assign questions"} actorName={actorName} pending={pending} missing={missing} error={error} />
          </form>
        </SheetContent>
      </Sheet>
  );
  if (controlled) return sheet;
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="min-w-0 flex-1 truncate text-tertiary">
        {unassigned === 0 ? "All have an owner" : `${assignedCount} of ${total} with an owner`}
      </span>
      {sheet}
    </div>
  );
}
