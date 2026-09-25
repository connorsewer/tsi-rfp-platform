"use client";

import { MoreHorizontal, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { withAdmin } from "@/components/shell/admin-prompt";
import { label } from "@/components/rfp/labels";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";
import { AddDocument } from "@/components/library/add-document";
import { TextLink } from "@/components/tsi/text-link";

/**
 * Settings › People, editable in place: who owns and backs up each subject area, the areas
 * themselves, and the roster. Each change is one server act that logs an event under the
 * actor's name; the page refreshes after it.
 */

type Act = (fd: FormData) => Promise<{ ok: boolean; message: string }>;
export interface PersonChoice {
  id: string;
  name: string;
}
export interface AreaRef {
  domain: string;
  subject: string | null;
  line_of_business: string | null;
}
export interface PersonDraft {
  person_id: string;
  name: string;
  title: string | null;
  department: string | null;
  email: string | null;
  phone: string | null;
  rfp_responsibility: string | null;
  left: boolean;
  covers: number;
  /** D-097: their resumes and bios on the People shelf, newest first. */
  files?: Array<{ content_item_id: string; title: string; kind: "resume" | "bio"; current: boolean }>;
}

const form = (values: Record<string, string | null | undefined>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v ?? "");
  return fd;
};

/** Runs an act, toasts its message, refreshes the page, and reports whether it worked. */
function useAct() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (act: Act, fd: FormData, done?: () => void) =>
    start(async () => {
      const r = await withAdmin(act)(fd);
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      done?.();
      router.refresh();
    });
  return { pending, run };
}

const areaFields = (a: AreaRef) => ({ domain: a.domain, subject: a.subject, line_of_business: a.line_of_business });
const areaTitle = (a: AreaRef) => a.subject ?? label(a.domain);

/** An owner or backup cell: the name, and a click opens a picker to change it (or clear a backup). */
export function CoverCell({
  area,
  role,
  current,
  away,
  people,
  act,
}: {
  area: AreaRef;
  role: "primary" | "backup";
  current: { id: string; name: string; title?: string | null } | null;
  away: boolean;
  people: PersonChoice[];
  act: Act;
}) {
  const [open, setOpen] = useState(false);
  const [person, setPerson] = useState(current?.id ?? "");
  const { pending, run } = useAct();
  const what = role === "primary" ? "owner" : "backup";
  const send = (id: string | null) => run(act, form({ ...areaFields(area), role, person_id: id }), () => setOpen(false));
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setPerson(current?.id ?? "");
      }}
    >
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={`Change the ${what} for ${areaTitle(area)}${current ? `, now ${current.name}` : ""}`}
            className="-mx-1.5 block w-[calc(100%+0.75rem)] truncate rounded-sm px-1.5 py-0.5 text-left hover:bg-surface-subtle focus-visible:focus-ring"
          />
        }
      >
        {current ? (
          <span title={current.title ?? undefined}>
            {current.name}
            {away && <span className="text-muted-foreground"> · away</span>}
          </span>
        ) : (
          <span className="text-tertiary">{role === "primary" ? "Nobody" : "Add backup"}</span>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72">
        <form
          className="flex flex-col gap-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (person) send(person);
          }}
        >
          <p className="text-meta text-muted-foreground">
            {role === "primary" ? "Owner" : "Backup"} for <span className="text-foreground">{areaTitle(area)}</span>
          </p>
          <ChoiceSelect aria-label={`${role === "primary" ? "Owner" : "Backup"} for ${areaTitle(area)}`} value={person} onValueChange={setPerson} placeholder="Choose a person" options={people.map((p) => ({ value: p.id, label: p.name }))} />
          <div className="flex items-center justify-end gap-1.5">
            {role === "backup" && current && (
              <Button type="button" size="sm" variant="ghost" className="mr-auto text-muted-foreground" disabled={pending} onClick={() => send(null)}>
                No backup
              </Button>
            )}
            <Button type="submit" size="sm" disabled={pending || !person || person === current?.id}>
              {pending && <Spinner />}
              Save
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/** Row menu for a subject area: rename it, or remove it (its owner and backup end today). */
export function AreaMenu({ area, rename, remove }: { area: AreaRef; rename: Act; remove: Act }) {
  const [mode, setMode] = useState<"rename" | "remove" | null>(null);
  const [to, setTo] = useState(area.subject ?? "");
  const { pending, run } = useAct();
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger aria-label={`More for ${areaTitle(area)}`} className={buttonVariants({ variant: "ghost", size: "icon-sm", className: "text-muted-foreground" })}>
          <MoreHorizontal aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          {area.subject && (
            <DropdownMenuItem
              onClick={() => {
                setTo(area.subject ?? "");
                setMode("rename");
              }}
            >
              Rename
            </DropdownMenuItem>
          )}
          <DropdownMenuItem variant="destructive" onClick={() => setMode("remove")}>
            Remove subject area
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={mode === "rename"} onOpenChange={(o) => !o && setMode(null)}>
        <DialogContent>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              run(rename, form({ ...areaFields(area), to }), () => setMode(null));
            }}
          >
            <DialogHeader>
              <DialogTitle>Rename subject area</DialogTitle>
            </DialogHeader>
            <FormField label="Name">
              <Input value={to} onChange={(e) => setTo(e.target.value)} autoFocus />
            </FormField>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setMode(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending || !to.trim()}>
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog open={mode === "remove"} onOpenChange={(o) => !o && setMode(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {areaTitle(area)}?</AlertDialogTitle>
            <AlertDialogDescription>Its owner and backup stop covering it today. Questions on it go to whoever covers {label(area.domain)} instead. The history stays.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <Button variant="destructive" disabled={pending} onClick={() => run(remove, form(areaFields(area)), () => setMode(null))}>
              Remove
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** New subject area under a library topic, with its owner and an optional backup. */
export function AddAreaButton({ domains, lines, people, act, domain: fixed, as = "button" }: { domains: string[]; lines: string[]; people: PersonChoice[]; act: Act; domain?: string; as?: "button" | "link" }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ domain: fixed ?? "", subject: "", line_of_business: "", owner_id: "", backup_id: "" });
  const { pending, run } = useAct();
  const set = (k: keyof typeof v) => (x: string) => setV((s) => ({ ...s, [k]: x }));
  const options = people.map((p) => ({ value: p.id, label: p.name }));
  const show = () => {
    setV({ domain: fixed ?? "", subject: "", line_of_business: "", owner_id: "", backup_id: "" });
    setOpen(true);
  };
  return (
    <>
      {as === "link" ? (
        <button type="button" onClick={show} className="rounded-sm text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground focus-visible:focus-ring">
          {label(fixed ?? "")}
        </button>
      ) : (
        <Button type="button" size={fixed ? "xs" : "sm"} variant="ghost" className={cn(fixed && "text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100")} onClick={show}>
          <Plus aria-hidden />
          {fixed ? "Add area" : "Add subject area"}
          {fixed && <span className="sr-only"> under {label(fixed)}</span>}
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              run(act, form(v), () => setOpen(false));
            }}
          >
            <DialogHeader>
              <DialogTitle>Add a subject area</DialogTitle>
            </DialogHeader>
            <FormField label="Library topic">
              <ChoiceSelect value={v.domain} onValueChange={set("domain")} placeholder="Choose a topic" options={domains.map((d) => ({ value: d, label: label(d) }))} />
            </FormField>
            <FormField label="Subject area" hint="What the person answers for, like “Pricing: rate cards”.">
              <Input value={v.subject} onChange={(e) => set("subject")(e.target.value)} />
            </FormField>
            <FormField label="Line of business">
              <ChoiceSelect value={v.line_of_business || "all"} onValueChange={(x) => set("line_of_business")(x === "all" ? "" : x)} options={[{ value: "all", label: "Every line" }, ...lines.map((l) => ({ value: l, label: label(l) }))]} />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Owner">
                <ChoiceSelect value={v.owner_id} onValueChange={set("owner_id")} placeholder="Choose a person" options={options} />
              </FormField>
              <FormField label="Backup">
                <ChoiceSelect value={v.backup_id || "none"} onValueChange={(x) => set("backup_id")(x === "none" ? "" : x)} options={[{ value: "none", label: "No backup yet" }, ...options]} />
              </FormField>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending || !v.domain || !v.subject.trim() || !v.owner_id}>
                Add
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

const BLANK: PersonDraft = { person_id: "", name: "", title: null, department: null, email: null, phone: null, rfp_responsibility: null, left: false, covers: 0 };

/**
 * Add a person, or edit one: name, title, department, email, phone and what they answer
 * for. Editing also offers "Mark as left", which ends the areas they cover today (and
 * "Back on the list" undoes it).
 */
export function PersonDialog({
  person,
  save,
  setLeft,
  addFile,
  trigger,
}: {
  person?: PersonDraft;
  save: Act;
  setLeft?: Act;
  /** D-097: adds a resume or bio for this person to the library's People shelf. */
  addFile?: (fd: FormData) => Promise<{ ok: boolean; message: string; id?: string; admin?: true }>;
  trigger: "add" | "name";
}) {
  const router = useRouter();
  const p = person ?? BLANK;
  const [open, setOpen] = useState(false);
  const [confirmLeft, setConfirmLeft] = useState(false);
  const [v, setV] = useState(p);
  const { pending, run } = useAct();
  const text = (k: keyof PersonDraft) => ({ value: (v[k] as string | null) ?? "", onChange: (e: React.ChangeEvent<HTMLInputElement>) => setV((s) => ({ ...s, [k]: e.target.value })) });
  const show = () => {
    setV(p);
    setOpen(true);
  };
  return (
    <>
      {trigger === "add" ? (
        <Button type="button" size="sm" variant="ghost" onClick={show}>
          <Plus aria-hidden />
          Add person
        </Button>
      ) : (
        <button type="button" onClick={show} className="truncate rounded-sm text-left hover:underline focus-visible:focus-ring" aria-label={`Edit ${p.name}`}>
          {p.name}
        </button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              run(save, form({ person_id: p.person_id, name: v.name, title: v.title, department: v.department, email: v.email, phone: v.phone, rfp_responsibility: v.rfp_responsibility }), () => setOpen(false));
            }}
          >
            <DialogHeader>
              <DialogTitle>{p.person_id ? p.name : "Add a person"}</DialogTitle>
            </DialogHeader>
            <FormField label="Name">
              <Input {...text("name")} autoFocus={!p.person_id} autoComplete="off" />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Title">
                <Input {...text("title")} autoComplete="off" />
              </FormField>
              <FormField label="Department">
                <Input {...text("department")} autoComplete="off" />
              </FormField>
              <FormField label="Email">
                <Input type="email" {...text("email")} autoComplete="off" />
              </FormField>
              <FormField label="Phone">
                <Input type="tel" {...text("phone")} autoComplete="off" />
              </FormField>
            </div>
            <FormField label="Answers for" hint="Free text from the SME list. Subject areas are set on the table.">
              <Input {...text("rfp_responsibility")} autoComplete="off" />
            </FormField>
            {p.person_id && addFile && !p.left && (
              <div className="grid gap-1.5 text-table">
                <div className="flex items-center justify-between gap-2">
                  <span id={`files-${p.person_id}`}>Resume and bio</span>
                  <AddDocument add={withAdmin(addFile)} person={p.name} trigger="quiet" onAdded={() => router.refresh()} />
                </div>
                {p.files?.length ? (
                  <ul aria-labelledby={`files-${p.person_id}`} className="grid gap-1">
                    {p.files.map((f) => (
                      <li key={f.content_item_id} className="flex min-w-0 items-baseline gap-2">
                        <TextLink href={`/content/${f.content_item_id}`} className="truncate">
                          {f.title}
                        </TextLink>
                        <span className="shrink-0 text-xs text-tertiary">{f.kind === "bio" ? "Bio" : "Resume"}{f.current ? "" : ", replaced"}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-muted-foreground">None on file. Key personnel packs can only propose people with one.</p>
                )}
              </div>
            )}
            <DialogFooter>
              {p.person_id && setLeft && (p.left || p.covers > 0) && (
                <Button
                  type="button"
                  variant="ghost"
                  className="text-muted-foreground sm:mr-auto"
                  disabled={pending}
                  onClick={() => (p.left ? run(setLeft, form({ person_id: p.person_id, left: "0" }), () => setOpen(false)) : setConfirmLeft(true))}
                >
                  {p.left ? "Back on the list" : "Mark as left"}
                </Button>
              )}
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending || !v.name.trim()}>
                {pending && <Spinner />}
                {p.person_id ? "Save" : "Add"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {setLeft && (
        <AlertDialog open={confirmLeft} onOpenChange={setConfirmLeft}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Mark {p.name} as left?</AlertDialogTitle>
              <AlertDialogDescription>
                They stop covering their {p.covers === 1 ? "subject area" : `${p.covers} subject areas`} today, and questions go to the backup. Today lists any open work of theirs so you can move it. Their name stays on past records.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <Button
                variant="destructive"
                disabled={pending}
                onClick={() =>
                  run(setLeft, form({ person_id: p.person_id, left: "1" }), () => {
                    setConfirmLeft(false);
                    setOpen(false);
                  })
                }
              >
                Mark as left
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
