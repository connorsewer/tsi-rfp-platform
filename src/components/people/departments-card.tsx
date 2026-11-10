"use client";

import { MoreHorizontal } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Card } from "@/components/tsi/card";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { RecordsAs } from "@/components/tsi/human-act";
import { SubmitButton } from "@/components/tsi/submit-button";
import { TextLink } from "@/components/tsi/text-link";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

/**
 * D-408. People › Departments: the departments experts are asked in as a whole, and who is in each. Writers and super
 * admins change members (Nikki's team are the go-between); only a super admin adds, renames or archives a department,
 * so writers see neither "Add a department" nor the row's More. Each change is one act recorded under the person's name.
 */

type Act = (fd: FormData) => Promise<{ ok: boolean; message: string }>;

export interface DepartmentRow {
  department_id: string;
  name: string;
  /** What gates the department is suggested for, from the fixed category words; null for one a super admin added. */
  suggested: string | null;
  /** D-409: how many items are with it now. */
  open: number;
  members: Array<{ person_id: string; name: string; title: string | null; only: string | null; only_for_lob: string | null; left: boolean }>;
}

export interface DepartmentActs {
  create: Act;
  rename: Act;
  archive: Act;
  add: Act;
  remove: Act;
}

const form = (values: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
};

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [key, setKey] = useState("");
  const run = (act: Act, fd: FormData, k: string, done?: (message: string) => void) => {
    setKey(k);
    start(async () => {
      const r = await act(fd);
      if (!r.ok) return void toast.error(r.message);
      if (done) done(r.message);
      else toast(r.message);
      router.refresh();
    });
  };
  return { pending, busy: (k: string) => pending && key === k, run };
}

export function DepartmentsCard({
  rows,
  people,
  lines,
  edit,
  admin,
  acts,
  actorName,
}: {
  rows: DepartmentRow[];
  /** Who a member change records as. */
  actorName: string;
  /** Everyone current on People, to add. */
  people: Array<{ id: string; name: string }>;
  /** Every line of business a membership can be limited to, with its words. */
  lines: Array<{ value: string; label: string }>;
  /** A writer or super admin: changes members. */
  edit: boolean;
  /** A super admin: adds, renames and archives departments. */
  admin: boolean;
  acts: DepartmentActs;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const shown = rows.find((r) => r.department_id === editing) ?? null;
  const allEmpty = rows.length > 1 && rows.every((r) => r.members.length === 0);
  return (
    <Card id="departments-h" title="Departments" meta={departmentsMeta(rows)} actions={admin && <AddDepartment act={acts.create} />}>
      <Table fixed inset="card" aria-labelledby="departments-h">
        <TableHeader>
          <TableRow>
            <TableHead className="w-[34%] @max-xl:w-[42%]">Department</TableHead>
            <TableHead>Members</TableHead>
            {admin && (
              <TableHead className="w-14">
                <span className="sr-only">More</span>
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((d) => (
            <TableRow key={d.department_id}>
              <TableCell className="max-w-0 align-top">
                <TextLink href={`/people/departments/${d.department_id}`} className="block [overflow-wrap:anywhere]">
                  {d.name}
                </TextLink>
                {d.open > 0 && <span className="block text-meta text-muted-foreground">{d.open === 1 ? "1 open item" : `${d.open} open items`}</span>}
                {d.suggested && <span className="block text-meta text-muted-foreground [overflow-wrap:anywhere] @max-xl:hidden">Gates about {d.suggested}</span>}
              </TableCell>
              <TableCell className="max-w-0 py-1 align-top">
                <MembersCell edit={edit} onEdit={() => setEditing(d.department_id)}>
                  {d.members.length === 0 ? (
                    // Rule 5 (D-449, P-36): when no department has members the count line says it once, and the rows keep the word for a screen reader.
                    <span className={allEmpty ? "sr-only" : "text-tertiary"}>Nobody yet</span>
                  ) : (
                    d.members.map((m) => (
                      <span key={m.person_id} className="min-w-0 [overflow-wrap:anywhere]">
                        {m.name}
                        {m.only && <span className="text-muted-foreground"> · {m.only}</span>}
                        {m.left && <span className="text-muted-foreground"> · left</span>}
                      </span>
                    ))
                  )}
                </MembersCell>
              </TableCell>
              {admin && (
                <TableCell className="py-1 text-right align-top">
                  <DepartmentMenu row={d} rename={acts.rename} archive={acts.archive} />
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {shown && <MembersDialog row={shown} actorName={actorName} people={people} lines={lines} add={acts.add} remove={acts.remove} onClose={() => setEditing(null)} />}
    </Card>
  );
}

/**
 * The card's count line, with its noun (D-449, P-36): how many departments, and once, how many have no members yet.
 * "5 departments", "5 departments, none has members yet", "3 of 5 departments have no members".
 */
export function departmentsMeta(rows: { members: unknown[] }[]): string | undefined {
  if (!rows.length) return undefined;
  const all = rows.length === 1 ? "1 department" : `${rows.length} departments`;
  const empty = rows.filter((r) => r.members.length === 0).length;
  if (!empty) return all;
  if (empty === rows.length) return rows.length === 1 ? "1 department, no members yet" : `${all}, none has members yet`;
  return `${empty} of ${all} ${empty === 1 ? "has" : "have"} no members`;
}

/** The members, wrapping in the cell; for a writer the whole cell opens the members window. */
function MembersCell({ edit, onEdit, children }: { edit: boolean; onEdit: () => void; children: React.ReactNode }) {
  const cls = "flex min-h-11 w-full flex-wrap content-start items-baseline gap-x-3 gap-y-0.5 px-1 py-0.5 text-left";
  if (!edit) return <div className={cls}>{children}</div>;
  return (
    <button type="button" onClick={onEdit} className={`${cls} rounded-md hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-ring`}>
      {children}
      <span className="text-meta text-muted-foreground underline underline-offset-2">Edit members</span>
    </button>
  );
}

function MembersDialog({
  row,
  people,
  lines,
  add,
  remove,
  onClose,
  actorName,
}: {
  row: DepartmentRow;
  actorName: string;
  people: Array<{ id: string; name: string }>;
  lines: Array<{ value: string; label: string }>;
  add: Act;
  remove: Act;
  onClose: () => void;
}) {
  const [person, setPerson] = useState("");
  const [lob, setLob] = useState("");
  const { busy, run } = useRun();
  const inIt = new Set(row.members.map((m) => m.person_id));
  const choices = people.filter((p) => !inIt.has(p.id)).map((p) => ({ value: p.id, label: p.name }));
  const missing = !person ? "Choose a person." : !lob ? "Choose which line of business." : null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{row.name} members</DialogTitle>
        </DialogHeader>
        {row.members.length === 0 ? (
          <p className="text-muted-foreground">Nobody yet.</p>
        ) : (
          <ul className="grid divide-y divide-divider">
            {row.members.map((m) => (
              <li key={m.person_id} className="flex min-w-0 items-center justify-between gap-2 py-1">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {m.name}
                  {(m.only || m.title) && <span className="text-muted-foreground"> · {m.only ?? m.title}</span>}
                  {m.left && <span className="text-muted-foreground"> · left</span>}
                </span>
                <Button
                  variant="ghost"
                  className="min-h-11 text-muted-foreground"
                  pending={busy(`remove-${m.person_id}`)}
                  onClick={() =>
                    run(remove, form({ department_id: row.department_id, person_id: m.person_id }), `remove-${m.person_id}`, (message) =>
                      toast(message, {
                        description: "They are no longer asked with the department.",
                        action: {
                          label: "Undo",
                          onClick: () => run(add, form({ department_id: row.department_id, person_id: m.person_id, lob: m.only_for_lob ?? "all" }), "undo"),
                        },
                      }),
                    )
                  }
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="grid gap-3 border-t border-divider pt-3 sm:grid-cols-2 sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (missing) return void toast.error(missing);
            run(add, form({ department_id: row.department_id, person_id: person, lob }), "add", (message) => {
              toast(message);
              setPerson("");
              setLob("");
            });
          }}
        >
          <FormField label="Add a person">
            <ChoiceSelect value={person} onValueChange={setPerson} options={choices} placeholder="Choose" aria-label="Person to add" />
          </FormField>
          <FormField label="Line of business">
            <ChoiceSelect value={lob} onValueChange={setLob} options={[{ value: "all", label: "Every line of business" }, ...lines]} placeholder="Choose" aria-label="Line of business" />
          </FormField>
          <RecordsAs actorName={actorName} className="text-meta sm:col-span-2" />
          <SubmitButton missing={missing} pending={busy("add")} keys={null} className="sm:col-span-2 sm:justify-self-start">
            Add
          </SubmitButton>
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AddDepartment({ act }: { act: Act }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const { busy, run } = useRun();
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        Add a department
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim()) return;
              run(act, form({ name }), "create", (message) => {
                toast(message);
                setName("");
                setOpen(false);
              });
            }}
          >
            <DialogHeader>
              <DialogTitle>Add a department</DialogTitle>
            </DialogHeader>
            <FormField label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            </FormField>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <SubmitButton missing={name.trim() ? null : "Type the name."} pending={busy("create")} keys={null}>
                Add
              </SubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function DepartmentMenu({ row, rename, archive }: { row: DepartmentRow; rename: Act; archive: Act }) {
  const [mode, setMode] = useState<"rename" | "archive" | null>(null);
  const [to, setTo] = useState(row.name);
  const { busy, run } = useRun();
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger aria-label={`More for ${row.name}`} className={buttonVariants({ variant: "ghost", size: "icon-sm", className: "text-muted-foreground" })}>
          <MoreHorizontal aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-36">
          <DropdownMenuItem
            onClick={() => {
              setTo(row.name);
              setMode("rename");
            }}
          >
            Rename
          </DropdownMenuItem>
          {!row.suggested && (
            <DropdownMenuItem variant="destructive" onClick={() => setMode("archive")}>
              Archive
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={mode === "rename"} onOpenChange={(o) => !o && setMode(null)}>
        <DialogContent>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!to.trim()) return;
              run(rename, form({ department_id: row.department_id, to }), "rename", (message) => {
                toast(message);
                setMode(null);
              });
            }}
          >
            <DialogHeader>
              <DialogTitle>Rename {row.name}</DialogTitle>
            </DialogHeader>
            <FormField label="Name">
              <Input value={to} onChange={(e) => setTo(e.target.value)} autoFocus />
            </FormField>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setMode(null)}>
                Cancel
              </Button>
              <SubmitButton missing={to.trim() ? null : "Type the new name."} pending={busy("rename")} keys={null}>
                Save
              </SubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog open={mode === "archive"} onOpenChange={(o) => !o && setMode(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive {row.name}?</AlertDialogTitle>
            <AlertDialogDescription>{row.name} and its members leave this list, while the history keeps who was in it.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <Button variant="destructive" pending={busy("archive")} onClick={() => run(archive, form({ department_id: row.department_id }), "archive", (m) => (toast(m), setMode(null)))}>
              Archive
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
