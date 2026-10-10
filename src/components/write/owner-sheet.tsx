"use client";

import { Optional } from "@/components/tsi/form-field";
import { count } from "@/lib/format/count";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { ActFooter, FIELD_LABEL, HELP, submitOnModEnter, type ActResult } from "@/components/tsi/human-act";
import { useUndo } from "@/components/shell/undo";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { Recorder } from "@/components/shell/signed-in";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

export interface OwnerPerson {
  id: string;
  name: string;
  department: string | null;
}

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
  undoGroup,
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
  assignGroup: (rfp_id: string, formData: FormData) => Promise<ActResult & { batch?: string }>;
  /** Puts a group assign back; the toast offers it as Undo. */
  undoGroup: (rfp_id: string, batch: string) => Promise<ActResult>;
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
  const [pending, startAssign] = useTransition();
  const { offer } = useUndo();
  const run = (fd: FormData) =>
    startAssign(async () => {
      const r = await assignGroup(rfpId, fd);
      if (!r.ok) return setError(r.message);
      const batch = r.batch;
      if (batch) offer({ message: r.message, undo: () => undoGroup(rfpId, batch) });
      else toast(r.message);
      reset();
      setOpen(false);
      router.refresh();
    });

  const size = group === "all" ? total : group === "unassigned" ? unassigned : (sections.find((s) => `section:${s.section}` === group)?.count ?? 0);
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
          <SheetTrigger className={cn(LINK_ALONE, "shrink-0")}>Assign questions</SheetTrigger>
        )}
        <SheetContent side="right" className="gap-0 overflow-y-auto p-0">
          <SheetHeader className="border-b border-border px-5 py-4">
            <SheetTitle>Question owners</SheetTitle>
            <SheetDescription className="text-table">
              Who writes each answer. {count(unassigned, "question")} of {total} {unassigned === 1 ? "has" : "have"} no owner. Each change goes on the record with your name.
            </SheetDescription>
          </SheetHeader>

          <section aria-labelledby={`${ids}-fill`} className="flex flex-col gap-2 border-b border-border px-5 py-4">
            <h3 id={`${ids}-fill`} className="text-table font-semibold">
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
                disabled={unassigned === 0}
                pending={filling}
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
                Fill {count(unassigned, "question")} from domain owners
              </Button>
              <span className="text-meta text-muted-foreground">
                Records as <b className="font-semibold text-foreground"><Recorder fallback={actorName} /></b>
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
              run(fd);
            }}
          >
            <h3 id={`${ids}-group-h`} className="text-table font-semibold">
              Give a group to one person
            </h3>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${ids}-group`} className={FIELD_LABEL}>
                Questions
              </label>
              <ChoiceSelect
                id={`${ids}-group`}
                value={group}
                onValueChange={setGroup}
                placeholder="Choose which questions"
                options={[
                  { value: "all", label: `Every question (${total})` },
                  ...(unassigned > 0 && unassigned < total ? [{ value: "unassigned", label: `Every question without an owner (${unassigned})` }] : []),
                  ...sections.map((s) => ({ value: `section:${s.section}`, label: `${s.section} (${count(s.count, "question")})` })),
                ]}
              />
              {(group === "all" || group.startsWith("section:")) && (
                <p className={HELP}>{group === "all" ? "Includes questions that already have an owner, suggested or chosen." : "Every question in the section, including ones that already have an owner."}</p>
              )}
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${ids}-owner`} className={FIELD_LABEL}>
                Owner
              </label>
              <ChoiceSelect
                id={`${ids}-owner`}
                value={owner}
                onValueChange={setOwner}
                placeholder="Choose a person"
                options={people.map((p) => ({ value: p.id, label: p.department ? `${p.name}, ${p.department}` : p.name }))}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${ids}-reason`} className={FIELD_LABEL}>
                Why them <Optional />
              </label>
              <Textarea id={`${ids}-reason`} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className="min-h-14" />
            </div>
            <ActFooter act={size > 0 ? `Assign ${count(size, "question")}` : "Assign questions"} actorName={actorName} pending={pending} missing={missing} error={error} />
          </form>
        </SheetContent>
      </Sheet>
  );
  if (controlled) return sheet;
  return (
    <div className="flex items-center gap-2 text-meta">
      <span className="min-w-0 flex-1 truncate text-tertiary">
        {unassigned === 0 ? "All have an owner" : `${assignedCount} of ${total} with an owner`}
      </span>
      {sheet}
    </div>
  );
}
