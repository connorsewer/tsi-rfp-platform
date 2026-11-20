"use client";

import { MoreHorizontal } from "lucide-react";
import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Card } from "@/components/tsi/card";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { RecordsAs } from "@/components/tsi/human-act";
import { PageHeader } from "@/components/tsi/page-header";
import { SubmitButton } from "@/components/tsi/submit-button";
import { TextLink } from "@/components/tsi/text-link";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ExpertDue } from "@/components/write/expert-due";

/**
 * D-409. A department's page: its open items and its members. Each item's row is the way to its gate. Writers and super
 * admins see each row's More (change the reply-by date, move it, take it back) and Copy reminder; a viewer sees neither.
 * Copy reminder puts the message on the clipboard and records the copy; Signet sends nothing.
 */

type Act = (fd: FormData) => Promise<{ ok: boolean; message: string }>;

export interface DepartmentItemRow {
  department_ask_id: string;
  rfp_name: string;
  label: string;
  text: string;
  /** The gate on its RFP's Requirements. */
  href: string;
  /** "Reply by Fri, Nov 7." or "Late. Was due Thu, Nov 5."; the zone is said once under the list. */
  due: string | null;
  /** The reply-by day as YYYY-MM-DD in TSI time, for the date picker. */
  due_day: string | null;
  late: boolean;
  /** The full name of who sent it. */
  sent_by: string;
}

export interface DepartmentPageActs {
  move: Act;
  due: Act;
  takeBack: Act;
  copy: Act;
}

const form = (values: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
};

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (act: Act, fd: FormData, done?: () => void) =>
    start(async () => {
      const r = await act(fd);
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      done?.();
      router.refresh();
    });
  return { pending, run };
}

export function DepartmentPage({
  department,
  items,
  members,
  others,
  reminder,
  dueNote,
  edit,
  actorName,
  acts,
}: {
  department: { department_id: string; name: string; topics: string | null };
  items: DepartmentItemRow[];
  members: Array<{ person_id: string; name: string; title: string | null; only: string | null }>;
  /** The other departments an item can move to. */
  others: Array<{ value: string; label: string }>;
  /** The reminder, word for word, as Copy reminder copies it; null for a viewer or with nothing open. */
  reminder: string | null;
  /** "Each date ends at 11:59 PM Eastern time.", said once under the items; null when no item has a date. */
  dueNote: string | null;
  /** A writer or super admin. */
  edit: boolean;
  actorName: string;
  acts: DepartmentPageActs | null;
}) {
  return (
    <>
      <PageHeader
        title={department.name}
        meta={department.topics ? `Gates about ${department.topics}` : undefined}
        primary={acts && reminder ? <CopyReminder departmentId={department.department_id} text={reminder} copy={acts.copy} /> : undefined}
      />
      <Card id="department-items-h" title="Open items" meta={items.length || undefined}>
        {items.length === 0 ? (
          <p className="px-4 py-6 text-body text-muted-foreground">Nothing is waiting for {department.name} now.</p>
        ) : (
          <ul aria-labelledby="department-items-h" className="flex flex-col divide-y divide-border">
            {items.map((it) => (
              <li key={it.department_ask_id} className="flex items-start gap-1 pr-2">
                <Link href={it.href} className="flex min-w-0 grow flex-col gap-1 px-4 py-3 outline-none hover:bg-surface-subtle focus-visible:focus-ring">
                  <span className="text-table text-muted-foreground [overflow-wrap:anywhere]">
                    {it.rfp_name} · Gate {it.label}
                  </span>
                  <span className="line-clamp-2 text-body text-pretty">{it.text}</span>
                  <span className="text-table text-muted-foreground [overflow-wrap:anywhere]">
                    {it.due && (it.late ? <span className="text-destructive">{it.due}</span> : it.due)} Sent by {it.sent_by}.
                  </span>
                </Link>
                {acts && <ItemMenu item={it} department={department.name} others={others} acts={acts} actorName={actorName} />}
              </li>
            ))}
          </ul>
        )}
        {items.length > 0 && dueNote && <p className="border-t border-border px-4 py-2.5 text-meta text-muted-foreground">{dueNote}</p>}
      </Card>
      <Card
        id="department-members-h"
        title="Members"
        meta={members.length || undefined}
        actions={edit && <TextLink href="/people#departments-h" className="text-table">Edit members</TextLink>}
      >
        {members.length === 0 ? (
          <p className="px-4 py-6 text-body text-muted-foreground">Nobody is in {department.name} yet.</p>
        ) : (
          <ul aria-labelledby="department-members-h" className="flex flex-col divide-y divide-border">
            {members.map((m) => (
              <li key={m.person_id} className="flex flex-col px-4 py-2.5">
                <span className="text-body [overflow-wrap:anywhere]">{m.name}</span>
                {(m.title || m.only) && <span className="text-table text-muted-foreground [overflow-wrap:anywhere]">{[m.title, m.only].filter(Boolean).join(" · ")}</span>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

/** Copies the reminder, then records the copy; without the copy nothing is recorded. */
function CopyReminder({ departmentId, text, copy }: { departmentId: string; text: string; copy: Act }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      pending={pending}
      onClick={() =>
        start(async () => {
          try {
            await navigator.clipboard.writeText(text);
          } catch {
            return void toast.error("The browser did not let Signet copy the text. Try again, or copy it from the reminder on Today.");
          }
          const r = await copy(form({ department_id: departmentId }));
          if (!r.ok) return void toast.error(r.message);
          toast(r.message);
          router.refresh();
        })
      }
    >
      Copy reminder
    </Button>
  );
}

function ItemMenu({ item, department, others, acts, actorName }: { item: DepartmentItemRow; department: string; others: Array<{ value: string; label: string }>; acts: DepartmentPageActs; actorName: string }) {
  const [mode, setMode] = useState<"due" | "move" | "back" | null>(null);
  const [day, setDay] = useState(item.due_day ?? "");
  const [to, setTo] = useState("");
  const { pending, run } = useRun();
  const close = () => setMode(null);
  const name = `${item.rfp_name}, gate ${item.label}`;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger aria-label={`More for ${name}`} className={buttonVariants({ variant: "ghost", size: "icon", className: "mt-2 shrink-0 text-muted-foreground" })}>
          <MoreHorizontal aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-52">
          <DropdownMenuItem
            onClick={() => {
              setDay(item.due_day ?? "");
              setMode("due");
            }}
          >
            Change reply-by date
          </DropdownMenuItem>
          {others.length > 0 && (
            <DropdownMenuItem
              onClick={() => {
                setTo("");
                setMode("move");
              }}
            >
              Move to another department
            </DropdownMenuItem>
          )}
          <DropdownMenuItem variant="destructive" onClick={() => setMode("back")}>
            Take back
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={mode === "due"} onOpenChange={(o) => !o && close()}>
        <DialogContent>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (day) run(acts.due, form({ department_ask_id: item.department_ask_id, due: day }), close);
            }}
          >
            <DialogHeader>
              <DialogTitle>Change the reply-by date for {name}</DialogTitle>
            </DialogHeader>
            <ExpertDue value={day} onChange={setDay} label="Reply by" />
            <RecordsAs actorName={actorName} className="text-meta" />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
              <SubmitButton missing={day ? null : "Choose a reply-by date."} pending={pending} keys={null}>
                Change date
              </SubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={mode === "move"} onOpenChange={(o) => !o && close()}>
        <DialogContent>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (to) run(acts.move, form({ department_ask_id: item.department_ask_id, to_department_id: to }), close);
            }}
          >
            <DialogHeader>
              <DialogTitle>Move {name}</DialogTitle>
            </DialogHeader>
            <FormField label="Move to">
              <ChoiceSelect value={to} onValueChange={setTo} options={others} placeholder="Choose" aria-label="Department to move it to" />
            </FormField>
            <RecordsAs actorName={actorName} className="text-meta" note=". It keeps who sent it and its reply-by date." />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
              <SubmitButton missing={to ? null : "Choose a department."} pending={pending} keys={null}>
                Move
              </SubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog open={mode === "back"} onOpenChange={(o) => !o && close()}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Take this back from {department}?</AlertDialogTitle>
            <AlertDialogDescription>The gate no longer waits for {department}, and the record keeps that it was sent.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it with {department}</AlertDialogCancel>
            <Button variant="destructive" pending={pending} onClick={() => run(acts.takeBack, form({ department_ask_id: item.department_ask_id }), close)}>
              Take back
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
