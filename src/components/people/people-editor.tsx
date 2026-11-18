"use client";

import { MoreHorizontal, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { withAdmin } from "@/components/shell/admin-prompt";
import { label } from "@/components/rfp/labels";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { DRAFTING_SPEED, type DraftingSpeed } from "@/lib/domain/enums";
import { SPEED_MEANS, SPEED_WORDS } from "@/lib/draft/speed-words";
import { FormField } from "@/components/tsi/form-field";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { isErased } from "@/lib/shell/people";
import { SubmitButton } from "@/components/tsi/submit-button";
import { AddDocument } from "@/components/library/add-document";
import { LINK_ALONE, TextLink } from "@/components/tsi/text-link";
import { ErasePerson, type EraseAct } from "@/components/people/erase-person";
import { Tip } from "@/components/tsi/tip";
import { ExpertLinkLine, type ExpertLinkState } from "@/components/people/expert-link-control";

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
  /** D-515. How fully RFPs they are deal owner on draft, unless an RFP says otherwise. Null: Standard. */
  drafting_speed?: DraftingSpeed | null;
  /** RFPs they are deal owner on. The speed field shows only for a deal owner, or someone who already has Full. */
  deals?: number;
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

function useAct() {
  const router = useRouter();
  const [pending, start] = useTransition();
  // Which act is running (by the key its button passes), so that button alone shows the Spinner.
  const [running, setRunning] = useState("");
  const run = (act: Act, fd: FormData, done?: () => void, key = "") => {
    setRunning(key);
    start(async () => {
      const r = await withAdmin(act)(fd);
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      done?.();
      router.refresh();
    });
  };
  const busy = (key = "") => pending && running === key;
  return { pending, busy, run };
}

/** In a dialog footer the missing line sits at the left, across from the buttons. */
const FOOTER_HINT = "self-center sm:order-first sm:mr-auto";

const areaFields = (a: AreaRef) => ({ domain: a.domain, subject: a.subject, line_of_business: a.line_of_business });
const areaTitle = (a: AreaRef) => a.subject ?? label(a.domain);

export function CoverCell({
  area,
  role,
  current,
  away,
  people,
  act,
  entries = 0,
}: {
  area: AreaRef;
  role: "primary" | "backup";
  current: { id: string; name: string; title?: string | null } | null;
  away: boolean;
  people: PersonChoice[];
  act: Act;
  /** Library entries in the area's topic the current owner holds, or nobody does. */
  entries?: number;
}) {
  const [open, setOpen] = useState(false);
  const [person, setPerson] = useState(current?.id ?? "");
  const [move, setMove] = useState(true);
  const { pending, busy, run } = useAct();
  const what = role === "primary" ? "owner" : "backup";
  const offerMove = role === "primary" && entries > 0 && !!person && person !== current?.id;
  const send = (id: string | null) =>
    run(act, form({ ...areaFields(area), role, person_id: id, ...(offerMove && move ? { move_entries: "1", move_from: current?.id ?? "" } : {}) }), () => setOpen(false), id ? "save" : "clear");
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setPerson(current?.id ?? "");
          setMove(true);
        }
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
          <Tip plain text={current.title ?? undefined}><span>
            {current.name}
            {away && <span className="text-muted-foreground"> · away</span>}
          </span></Tip>
        ) : (
          <span className="text-tertiary">{role === "primary" ? "Nobody" : "Add backup"}</span>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72">
        <form
          className="flex flex-col gap-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!person || pending) return;
            if (person === current?.id) return setOpen(false);
            send(person);
          }}
        >
          <p className="text-meta text-muted-foreground">
            {role === "primary" ? "Owner" : "Backup"} for <span className="text-foreground">{areaTitle(area)}</span>
          </p>
          <ChoiceSelect aria-label={`${role === "primary" ? "Owner" : "Backup"} for ${areaTitle(area)}`} value={person} onValueChange={setPerson} placeholder="Choose a person" options={people.map((p) => ({ value: p.id, label: p.name }))} />
          {offerMove && (
            <Label className="flex items-start gap-2 text-table font-normal">
              <Checkbox checked={move} onCheckedChange={(on) => setMove(on === true)} className="mt-0.5" />
              <span className="text-pretty">
                Also make them owner of {entries} {label(area.domain)} {entries === 1 ? "entry" : "entries"}
                <span className="block text-meta text-muted-foreground">{current ? `${current.name}'s, and those with no owner` : "Those with no owner"}</span>
              </span>
            </Label>
          )}
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {role === "backup" && current && (
              <Button type="button" size="sm" variant="ghost" className="mr-auto text-muted-foreground" disabled={pending && !busy("clear")} pending={busy("clear")} onClick={() => send(null)}>
                No backup
              </Button>
            )}
            <SubmitButton missing={person ? null : "Choose a person."} pending={busy("save")} keys={null} primary={false} className="h-7 gap-1" hintClassName="basis-full text-right">
              Save
            </SubmitButton>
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
  const { pending, busy, run } = useAct();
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
              if (!to.trim() || pending) return;
              run(rename, form({ ...areaFields(area), to }), () => setMode(null), "rename");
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
              <SubmitButton missing={to.trim() ? null : "Type the new name."} pending={busy("rename")} keys={null} primary={false} hintClassName={FOOTER_HINT}>
                Save
              </SubmitButton>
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
            <Button variant="destructive" pending={busy("remove")} onClick={() => run(remove, form(areaFields(area)), () => setMode(null), "remove")}>
              Remove
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** New subject area under a library topic, with its owner and an optional backup. */
/** `uncovered` topics (nobody covers them yet) lead the topic list, marked. */
export function AddAreaButton({ domains, lines, people, act, domain: fixed, uncovered = [], label: text }: { domains: string[]; lines: string[]; people: PersonChoice[]; act: Act; domain?: string; uncovered?: string[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ domain: fixed ?? "", subject: "", line_of_business: "", owner_id: "", backup_id: "" });
  const { pending, run } = useAct();
  const missing = !v.domain ? "Choose a library topic." : !v.subject.trim() ? "Name the subject area." : !v.owner_id ? "Choose an owner." : null;
  const set = (k: keyof typeof v) => (x: string) => setV((s) => ({ ...s, [k]: x }));
  const options = people.map((p) => ({ value: p.id, label: p.name }));
  const gap = new Set(uncovered);
  const topics = [...domains.filter((d) => gap.has(d)), ...domains.filter((d) => !gap.has(d))].map((d) => ({ value: d, label: gap.has(d) ? `${label(d)} · nobody yet` : label(d) }));
  const show = () => {
    setV({ domain: fixed ?? "", subject: "", line_of_business: "", owner_id: "", backup_id: "" });
    setOpen(true);
  };
  return (
    <>
      {/* P-23: a quiet act with an icon is the bordered button (Insights' Download); the per-group "Add area" stays a hover helper. */}
      <Button type="button" size={fixed ? "xs" : "sm"} variant={fixed ? "ghost" : "outline"} className={cn(fixed && "text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100")} onClick={show}>
        <Plus aria-hidden />
        {text ?? (fixed ? "Add area" : "Add subject area")}
        {fixed && <span className="sr-only"> under {label(fixed)}</span>}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (missing || pending) return;
              run(act, form(v), () => setOpen(false));
            }}
          >
            <DialogHeader>
              <DialogTitle>Add a subject area</DialogTitle>
            </DialogHeader>
            <FormField label="Library topic">
              <ChoiceSelect value={v.domain} onValueChange={set("domain")} placeholder="Choose a topic" options={topics} />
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
              <SubmitButton missing={missing} pending={pending} keys={null} primary={false} hintClassName={FOOTER_HINT}>
                Add
              </SubmitButton>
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
 * "Back on the list" undoes it), and, for a super admin, erasing them.
 */
export function PersonDialog({
  person,
  save,
  setLeft,
  addFile,
  erase,
  expertLink,
  trigger,
}: {
  person?: PersonDraft;
  save: Act;
  setLeft?: Act;
  /** D-097: adds a resume or bio for this person to the library's People shelf. */
  addFile?: (fd: FormData) => Promise<{ ok: boolean; message: string; id?: string; admin?: true }>;
  /** Erase someone who asked to be forgotten. Super admins only. */
  erase?: EraseAct;
  /** D-273: their one expert link across RFPs; its acts are on the Expert links card (D-341). */
  expertLink?: ExpertLinkState;
  trigger: "add" | "name";
}) {
  const router = useRouter();
  const p = person ?? BLANK;
  const [open, setOpen] = useState(false);
  const [confirmLeft, setConfirmLeft] = useState(false);
  const [confirmErase, setConfirmErase] = useState(false);
  const erased = isErased(p);
  const [v, setV] = useState(p);
  const dealOwner = !!p.deals || !!p.drafting_speed;
  const { pending, busy, run } = useAct();
  const text = (k: keyof PersonDraft) => ({ value: (v[k] as string | null) ?? "", onChange: (e: React.ChangeEvent<HTMLInputElement>) => setV((s) => ({ ...s, [k]: e.target.value })) });
  const show = () => {
    setV(p);
    setOpen(true);
  };
  return (
    <>
      {trigger === "add" ? (
        <Button type="button" size="sm" variant="outline" onClick={show}>
          <Plus aria-hidden />
          Add person
        </Button>
      ) : (
        <button type="button" onClick={show} className={cn(LINK_ALONE, "truncate text-left")} aria-label={`Edit ${p.name}`}>
          {p.name}
        </button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!v.name.trim() || pending) return;
              // A person who is no deal owner has no speed field, so the form leaves their setting as it is.
              run(save, form({ person_id: p.person_id, name: v.name, title: v.title, department: v.department, email: v.email, phone: v.phone, rfp_responsibility: v.rfp_responsibility, ...(dealOwner ? { drafting_speed: v.drafting_speed ?? "standard" } : {}) }), () => setOpen(false), "save");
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
            <FormField label="Answers for">
              <Input {...text("rfp_responsibility")} autoComplete="off" />
            </FormField>
            {dealOwner && <FormField label="Answer length on their RFPs">
              <ChoiceSelect
                value={v.drafting_speed ?? "standard"}
                onValueChange={(x) => setV((s) => ({ ...s, drafting_speed: x as DraftingSpeed }))}
                options={DRAFTING_SPEED.map((d) => ({ value: d, label: `${SPEED_WORDS[d]}: ${SPEED_MEANS[d].toLowerCase().replace(/\.$/, "")}` }))}
              />
            </FormField>}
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
                        <span className="shrink-0 text-meta text-tertiary">{f.kind === "bio" ? "Bio" : "Resume"}{f.current ? "" : ", replaced"}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-meta text-muted-foreground">None saved. Key personnel packs can only propose people with one.</p>
                )}
              </div>
            )}
            {p.person_id && expertLink && !p.left && <ExpertLinkLine link={expertLink} />}
            {p.person_id && erase && !erased && (
              <p className="text-table">
                <button type="button" onClick={() => setConfirmErase(true)} className="rounded-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:focus-ring">
                  Erase this person…
                </button>
              </p>
            )}
            <DialogFooter>
              {p.person_id && setLeft && (p.left || p.covers > 0) && (
                <Button
                  type="button"
                  variant="ghost"
                  className="text-muted-foreground sm:mr-auto"
                  disabled={pending && !busy("back")}
                  pending={busy("back")}
                  onClick={() => (p.left ? run(setLeft, form({ person_id: p.person_id, left: "0" }), () => setOpen(false), "back") : setConfirmLeft(true))}
                >
                  {p.left ? "Back on the list" : "Mark as left"}
                </Button>
              )}
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <SubmitButton missing={v.name.trim() ? null : "Type their name."} pending={busy("save")} keys={null} primary={false} hintClassName="self-center">
                {p.person_id ? "Save" : "Add"}
              </SubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {erase && p.person_id && <ErasePerson personId={p.person_id} name={p.name} act={erase} open={confirmErase} onOpenChange={setConfirmErase} onErased={() => setOpen(false)} />}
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
                pending={busy("left")}
                onClick={() =>
                  run(
                    setLeft,
                    form({ person_id: p.person_id, left: "1" }),
                    () => {
                      setConfirmLeft(false);
                      setOpen(false);
                    },
                    "left",
                  )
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
