"use client";

import { LateMark } from "@/components/tsi/deadline-chip";
import { Ellipsis, Flag, Plus, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";
import { AddToAskItem, useRowMenu } from "@/components/ask/add-to-ask";
import { useKeys } from "@/components/shell/keymap";
import { StatePill } from "@/components/tsi/state-pill";
import { SubmitButton } from "@/components/tsi/submit-button";
import { TextLink } from "@/components/tsi/text-link";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow, TableUnder } from "@/components/ui/table";
import { MILESTONE_STATUS_CHOICES, PLAN_STATUS_WORDS } from "@/lib/decide/task-status";
import { plannedDate, plannedDay } from "@/lib/format/date";
import { cn } from "@/lib/utils";
import { useZone } from "@/components/shell/zone";
import { DatePicker } from "@/components/tsi/date-picker";

/**
 * The plan's rows, editable where they sit: a row menu opens
 * the name and the date in place, Enter saves, Esc puts the row back. Nothing opens a page or a
 * sheet. A viewer who can't change the plan gets no menu at all.
 */


/** Esc leaves the edit while focus is inside it (docs/ui/interaction.md, Keys: a region's own binding). */
function useEscToCancel<T extends HTMLElement>(on: boolean, cancel: () => void) {
  const ref = useRef<T>(null);
  useKeys([{ keys: "escape", moves: true, label: "Cancel the edit", enabled: on, run: cancel }], { within: ref, group: "Plan" });
  return ref;
}

/** What an edit still needs, in words, or null when it can save. */
const needs = (title: string, day: string, what: string) =>
  !title.trim() && !day ? `Name the ${what} and pick a date.` : !title.trim() ? `Name the ${what}.` : !day ? "Choose a date." : null;

/** One save at a time, with the result as a toast and a refresh when it landed. */
function useSave() {
  const [pending, start] = useTransition();
  const router = useRouter();
  const save = (run: () => Promise<DecideActionResult>, done?: () => void) =>
    start(async () => {
      const r = await run();
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      done?.();
      router.refresh();
    });
  return { pending, save };
}

function RowMenuTrigger({ label }: { label: string }) {
  return (
    <DropdownMenuTrigger aria-label={label} render={<Button variant="ghost" size="icon-sm" className="text-muted-foreground data-popup-open:bg-surface-hover" />}>
      <Ellipsis aria-hidden />
    </DropdownMenuTrigger>
  );
}

export interface PlanTask {
  task_id: string;
  title: string;
  due_at: string;
  removable: boolean;
  /**
   * Not complete or cancelled, and its due day has passed: its late words ("Late 7 days"), worked out on the server so the
   * row renders the same on both sides. Null when it isn't late, or when the card's count line already says every task is (rule 5).
   */
  late?: string | null;
  /** Where its work is done, from its type (`planGoTo`); null when the type is not one the table knows. */
  goTo?: { href: string; place: string } | null;
}

/**
 * A task row. The owner and status cells are the existing pickers, passed in as they render
 * today; this row adds the in-place edit of the name and due date and the remove act.
 */
export function TaskRow({
  task,
  canEdit,
  lastDay,
  cells,
  edit,
  remove,
}: {
  task: PlanTask;
  canEdit: boolean;
  /** The deadline day ("2026-11-20"), the latest a date picker offers. */
  lastDay: string | null;
  /**
   * The row's cells between the name and the due date, and after it, in column order; and what shows
   * under the name, after the due date, once the pane is too narrow for their columns (the owner and status pickers, dropped below 36rem).
   */
  cells: { middle: React.ReactNode; after: React.ReactNode; under?: React.ReactNode };
  edit: (task_id: string, title: string, due: string) => Promise<DecideActionResult>;
  remove: (task_id: string) => Promise<DecideActionResult>;
}) {
  const zone = useZone();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(task.title);
  const [due, setDue] = useState(plannedDate(task.due_at, zone));
  const [asking, setAsking] = useState(false);
  const { pending, save } = useSave();
  const open = () => {
    setTitle(task.title);
    setDue(plannedDate(task.due_at, zone));
    setEditing(true);
  };
  const cancel = () => setEditing(false);
  const submit = () => save(() => edit(task.task_id, title, due), () => setEditing(false));
  const rowRef = useEscToCancel<HTMLTableRowElement>(editing, cancel);
  // A viewer's menu holds only Add to Ask.
  const menu = useRowMenu(canEdit);

  // One More menu, drawn in its own column on a wider pane and at the end of the name's line on a narrow one (tables.md › Phone row).
  const rowMenu = menu && !editing && (
    <DropdownMenu>
      <RowMenuTrigger label={`More for ${task.title}`} />
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        {canEdit && <DropdownMenuItem onClick={open}>Rename or change due date</DropdownMenuItem>}
        <AddToAskItem pin={{ kind: "task", id: task.task_id, label: task.title }} />
        {canEdit && task.removable && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => setAsking(true)}>
              Remove task
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <TableRow ref={rowRef} data-row={task.task_id}>
      {editing ? (
        // The name takes the cell's width, with the date, Save and Cancel under it, so the edit row
        // is no wider than the rows around it and the table never scrolls sideways.
        <TableCell className="py-1.5 align-top">
          <form
            className="flex min-w-0 flex-wrap items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (!pending) submit();
            }}
          >
            <Input aria-label="Task name" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus maxLength={200} className="h-7 w-full px-1.5" />
            <DatePicker aria-label="Due date" value={due} max={lastDay} onChange={setDue} className="h-7 w-36 max-w-full px-1.5" />
            <SubmitButton missing={needs(title, due, "task")} pending={pending} keys={null} primary={false} variant="outline" className="h-6 gap-1 px-2 text-meta" hintClassName="order-last basis-full">
              Save
            </SubmitButton>
            <Button type="button" size="xs" variant="ghost" onClick={cancel}>
              Cancel
            </Button>
          </form>
        </TableCell>
      ) : (
        <TableCell className="font-medium">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1 break-words @xl:truncate" title={task.goTo ? `Go to ${task.goTo.place}` : task.title}>
              {/* A Go to name is a link in the People table's look; on a touch screen its box is 44 px tall at its own width, so it stops short of More. */}
              {task.goTo ? (
                <TextLink href={task.goTo.href} className="pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">
                  {task.title}
                </TextLink>
              ) : (
                task.title
              )}
            </div>
            {rowMenu && <div className="-my-1 shrink-0 @xl:hidden">{rowMenu}</div>}
          </div>
          {/* Below 36rem Due, Owner and Status drop; they come under the name in one line, so a phone says when, who and where it stands. */}
          <TableUnder>
            <span className="tabular-nums">
              Due {plannedDay(task.due_at, zone)}
              {task.late && <> · <LateMark size="sm" words={task.late} className="align-[-0.2em]" /></>}
            </span>
            {cells.under}
          </TableUnder>
        </TableCell>
      )}
      {cells.middle}
      {/* While the row is edited its date is in the form, under the name. */}
      {/* Drops with the page's Due header (plan/page.tsx DROP) below a 36rem table; the date stays in the edit form. */}
      <TableCell hide="xl" className="whitespace-nowrap">
        {editing ? null : (
          <>
            {plannedDay(task.due_at, zone)}
            {/* D-332: the one late mark, under the date. */}
            {task.late && <LateMark size="sm" words={task.late} className="mt-0.5 flex w-fit" />}
          </>
        )}
      </TableCell>
      {cells.after}
      <TableCell hide="xl" className="w-9 py-0 text-right">
        {menu && !editing && (
          <>
            {rowMenu}
            <AlertDialog open={asking} onOpenChange={setAsking}>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Remove &ldquo;{task.title}&rdquo;?</AlertDialogTitle>
                  <AlertDialogDescription>It comes off the plan. Activity keeps a record that you removed it.</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep it</AlertDialogCancel>
                  <Button variant="destructive" pending={pending} onClick={() => save(() => remove(task.task_id), () => setAsking(false))}>
                    Remove task
                  </Button>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </>
        )}
      </TableCell>
    </TableRow>
  );
}

/** Under the task table: one quiet button that opens a name and a due date in place. */
export function AddTask({ lastDay, add }: { lastDay: string | null; add: (title: string, due: string) => Promise<DecideActionResult> }) {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const { pending, save } = useSave();
  const close = () => {
    setAdding(false);
    setTitle("");
    setDue("");
  };
  const formRef = useEscToCancel<HTMLFormElement>(adding, close);

  if (!adding) {
    return (
      <div>
        <Button type="button" variant="ghost" size="sm" onClick={() => setAdding(true)}>
          <Plus aria-hidden />
          Add a task
        </Button>
      </div>
    );
  }
  return (
    <form
      ref={formRef}
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!pending) save(() => add(title, due), close);
      }}
    >
      <Input aria-label="Task name" placeholder="What needs doing" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus maxLength={200} className="h-7 w-72 max-w-full px-1.5" />
      <label className="flex items-center gap-1.5 text-table text-muted-foreground">
        Due
        <DatePicker value={due} max={lastDay} onChange={setDue} className="h-7 w-40 px-1.5" />
      </label>
      <SubmitButton missing={needs(title, due, "task")} pending={pending} keys={null} primary={false} variant="outline" className="h-7 gap-1" hintClassName="order-last basis-full">
        Add task
      </SubmitButton>
      <Button type="button" size="sm" variant="ghost" onClick={close}>
        Cancel
      </Button>
    </form>
  );
}

export interface PlanMilestone {
  milestone_id: string;
  title: string;
  planned_at: string;
  status: string;
  source_deadline: boolean;
  roleText: string | null;
  /** Planned after the RFP's deadline. */
  afterDeadline: boolean;
  /** D-332: open and its day has gone by, as late words; null otherwise, or when the card says every milestone is. */
  late: string | null;
  /** Where its work is done, from its type (`planGoTo`); null when there is no page for it. */
  goTo?: { href: string; place: string } | null;
}

/**
 * A timeline row. The menu renames or re-dates it and sets its status. The deadline milestone
 * keeps its date, since it is the RFP's deadline; its name and status still change here.
 */
export function MilestoneRow({
  milestone: m,
  canEdit,
  lastDay,
  edit,
  setStatus,
}: {
  milestone: PlanMilestone;
  canEdit: boolean;
  lastDay: string | null;
  edit: (milestone_id: string, title: string, date: string) => Promise<DecideActionResult>;
  setStatus: (milestone_id: string, status: string) => Promise<DecideActionResult>;
}) {
  const zone = useZone();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(m.title);
  const [date, setDate] = useState(plannedDate(m.planned_at, zone));
  const { pending, save } = useSave();
  const formId = useId();

  const open = () => {
    setTitle(m.title);
    setDate(plannedDate(m.planned_at, zone));
    setEditing(true);
  };
  const rowRef = useEscToCancel<HTMLLIElement>(editing, () => setEditing(false));
  const menu = useRowMenu(canEdit);

  return (
    <li
      ref={rowRef}
      data-row={m.milestone_id}
      className={cn("grid items-baseline gap-3 border-b border-border py-1.5 last:border-0", editing && !m.source_deadline ? "grid-cols-[auto_minmax(0,1fr)_auto]" : "grid-cols-[4.5rem_minmax(0,1fr)_auto]", m.source_deadline && "font-semibold", pending && "opacity-60")}
    >
      {editing && !m.source_deadline ? (
        <DatePicker form={formId} aria-label="Milestone date" value={date} max={lastDay} onChange={setDate} className="-my-1 h-7 w-40 px-1.5 font-normal" />
      ) : (
        <span className="tabular-nums text-muted-foreground">{plannedDay(m.planned_at, zone)}</span>
      )}
      {editing ? (
        <form
          id={formId}
          className="-my-1 flex flex-wrap items-center gap-1.5 font-normal"
          onSubmit={(e) => {
            e.preventDefault();
            if (!pending) save(() => edit(m.milestone_id, title, date), () => setEditing(false));
          }}
        >
          <Input aria-label="Milestone name" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus maxLength={200} className="h-7 min-w-0 flex-1 px-1.5" />
          <SubmitButton missing={needs(title, date, "milestone")} pending={pending} keys={null} primary={false} variant="outline" className="h-6 gap-1 px-2 text-meta" hintClassName="order-last basis-full">
            Save
          </SubmitButton>
          <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </form>
      ) : (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {m.source_deadline && <Flag aria-hidden className="size-3.5 shrink-0" />}
          {m.goTo ? (
            <TextLink href={m.goTo.href} title={`Go to ${m.goTo.place}`} className="pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">
              {m.title}
            </TextLink>
          ) : (
            m.title
          )}
          {m.source_deadline && <span className="text-meta">Deadline</span>}
          {m.roleText && <span className="text-meta font-normal text-muted-foreground">{m.roleText}</span>}
          {m.late && <LateMark size="sm" words={m.late} className="font-medium" />}
          {m.afterDeadline && (
            <span className="inline-flex items-center gap-1 text-meta font-normal text-muted-foreground">
              <TriangleAlert aria-hidden className="size-3" />
              Past the deadline
            </span>
          )}
          {m.status !== "not_started" && <StatePill state={m.status} />}
        </span>
      )}
      <span className="-my-1 self-center">
        {menu && !editing && (
          <DropdownMenu>
            <RowMenuTrigger label={`More for ${m.title}`} />
            <DropdownMenuContent align="end" className="w-auto min-w-44">
              {canEdit && <DropdownMenuItem onClick={open}>{m.source_deadline ? "Rename" : "Rename or change date"}</DropdownMenuItem>}
              <AddToAskItem pin={{ kind: "milestone", id: m.milestone_id, label: m.title }} />
              {canEdit && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>Status</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuRadioGroup value={m.status} onValueChange={(v: string) => v !== m.status && save(() => setStatus(m.milestone_id, v))}>
                      {MILESTONE_STATUS_CHOICES.map((s) => (
                        <DropdownMenuRadioItem key={s} value={s}>
                          {PLAN_STATUS_WORDS[s]}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </span>
    </li>
  );
}
