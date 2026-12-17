"use client";

import { Ellipsis } from "lucide-react";
import Link from "@/components/ui/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { addFactSectionAction, placeFactsAction, removeFactSectionAction, renameFactSectionAction, reorderFactSectionAction, undoFactSectionAction } from "@/app/content/facts/actions";
import { withAdmin } from "@/components/shell/admin-prompt";
import { useUndo } from "@/components/shell/undo";
import { FormField } from "@/components/tsi/form-field";
import { SubmitButton } from "@/components/tsi/submit-button";
import { LINK_INLINE } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { TableGroupRow } from "@/components/ui/table";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { cn } from "@/lib/utils";
import { count } from "@/lib/format/count";
import type { RegistryRow } from "@/lib/facts/registry-list";
import type { SectionGroup } from "@/lib/facts/fact-groups";

type Result = { ok: boolean; message: string; batch?: string };
type SectionList = ReadonlyArray<{ section_id: string; name: string; fact_ids: readonly string[] }>;

/** D-637. Runs a section act; its toast offers Undo by the batch it returns (`fact_section_undo`). `after` runs after each, and after its Undo. */
export function useSectionAct(after?: () => void) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const { offer } = useUndo();
  const run = (act: () => Promise<Result>, then?: () => void) =>
    start(async () => {
      const r = await withAdmin(act)();
      if (!r.ok) return void toast.error(r.message);
      then?.();
      const batch = r.batch;
      if (batch)
        offer({
          message: r.message,
          undo: async () => {
            const u = await withAdmin(() => undoFactSectionAction(batch))();
            after?.();
            router.refresh();
            return u;
          },
        });
      else toast(r.message);
      after?.();
      router.refresh();
    });
  return { pending, run };
}

/** One text box for a section's name: New section and Rename. The button never greys out; an empty name says so beside the field. */
function NameDialog({ open, onOpenChange, title, start, submit, pending }: { open: boolean; onOpenChange: (v: boolean) => void; title: string; start: string; submit: (name: string) => void; pending: boolean }) {
  const [name, setName] = useState(start);
  const [missing, setMissing] = useState(false);
  // The dialog is opened from outside, so each opening starts from `start` here, not in onOpenChange.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setName(start);
      setMissing(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form
          id="fact-section-name"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return setMissing(true);
            submit(name);
          }}
        >
          <FormField label="Name" error={missing ? "Give the section a name." : null}>
            <Input
              autoFocus
              value={name}
              maxLength={60}
              onChange={(e) => {
                setName(e.target.value);
                setMissing(false);
              }}
            />
          </FormField>
        </form>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <SubmitButton form="fact-section-name" missing={null} hint={false} pending={pending}>
            {title === "New section" ? "Add section" : "Save"}
          </SubmitButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const NEW_PARAM = "new";

/**
 * D-637. "New section…" in Library › Facts's More menu: used a few times, so it does not take a toolbar button.
 * The menu closes when an item is pressed, so the item opens the dialog by the address and `NewFactSection` draws it.
 */
export function NewFactSectionItem() {
  const sp = useSearchParams();
  const q = new URLSearchParams(sp);
  q.set(NEW_PARAM, "section");
  return <DropdownMenuItem render={<Link href={`?${q.toString()}`} scroll={false} />}>New section…</DropdownMenuItem>;
}

/** D-637. The New section dialog, open while the address says so; closing it takes that out of the address. */
export function NewFactSection() {
  const sp = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const open = sp.get(NEW_PARAM) === "section";
  const close = () => {
    const q = new URLSearchParams(sp);
    q.delete(NEW_PARAM);
    router.replace(q.size ? `${path}?${q.toString()}` : path, { scroll: false });
  };
  const { pending, run } = useSectionAct();
  return <NameDialog open={open} onOpenChange={(v) => !v && close()} title="New section" start="" pending={pending} submit={(name) => run(() => addFactSectionAction(name), close)} />;
}

/**
 * D-637. A section's heading on Library › Facts: its name and how many facts it holds, and for anyone who edits a
 * menu of its acts. The count is of the rows shown, so it adds up with a filter on. An empty section says so, with
 * Move facts, while no filter hides it.
 */
export function FactSectionHeading({ cols, section, sections, facts, canEdit }: { cols: number; section: SectionGroup; sections: SectionList; facts: readonly RegistryRow[]; canEdit: boolean }) {
  const [dialog, setDialog] = useState<"rename" | "add" | null>(null);
  const { pending, run } = useSectionAct();
  const at = sections.findIndex((s) => s.section_id === section.section_id);
  return (
    <>
      <TableGroupRow colSpan={cols}>
        <span className="flex items-center gap-2">
          <span className="min-w-0 truncate">{section.name}</span>
          <span className="font-normal text-muted-foreground tabular-nums" aria-label={count(section.rows.length, "fact")}>
            · {section.rows.length}
          </span>
          {canEdit && (
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className="ml-auto -my-1 text-muted-foreground" aria-label={`Section ${section.name}: more`} />}>
                <Ellipsis aria-hidden />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-auto min-w-44">
                <DropdownMenuItem onClick={() => setDialog("add")}>Move facts here</DropdownMenuItem>
                <DropdownMenuItem onClick={() => setDialog("rename")}>Rename</DropdownMenuItem>
                {at > 0 && <DropdownMenuItem onClick={() => run(() => reorderFactSectionAction(section.name, at))}>Move up</DropdownMenuItem>}
                {at < sections.length - 1 && <DropdownMenuItem onClick={() => run(() => reorderFactSectionAction(section.name, at + 2))}>Move down</DropdownMenuItem>}
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={() => run(() => removeFactSectionAction(section.name))}>
                  Remove section
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </span>
      </TableGroupRow>
      {section.total === 0 && (
        <tr>
          <td colSpan={cols} className="px-(--cell-px) py-2 text-table text-muted-foreground">
            No facts yet.
            {canEdit && (
              <>
                {" "}
                <button type="button" className={LINK_INLINE} onClick={() => setDialog("add")}>
                  Move facts
                </button>
              </>
            )}
          </td>
        </tr>
      )}
      {canEdit && (
        <>
          <NameDialog open={dialog === "rename"} onOpenChange={(v) => setDialog(v ? "rename" : null)} title="Rename section" start={section.name} pending={pending} submit={(name) => run(() => renameFactSectionAction(section.name, name), () => setDialog(null))} />
          {dialog === "add" && <MoveFactsDialog section={section.name} sections={sections} facts={facts} onClose={() => setDialog(null)} />}
        </>
      )}
    </>
  );
}

/**
 * D-637. "Move facts to <section>": the find starts on the section's name, so the facts named for it come first.
 * "Choose all" takes only the facts the find shows that are in no section: a fact in another section says so and is
 * ticked one at a time, so a bulk link never takes a fact from someone's heading. Certifications are not listed.
 * Undo on the toast.
 */
function MoveFactsDialog({ section, sections, facts, onClose }: { section: string; sections: SectionList; facts: readonly RegistryRow[]; onClose: () => void }) {
  const [find, setFind] = useState(section);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [none, setNone] = useState(false);
  const { pending, run } = useSectionAct();
  const where = useMemo(() => new Map(sections.flatMap((s) => s.fact_ids.map((id) => [id, s.name] as const))), [sections]);
  const offered = facts.filter((f) => !f.certification && !f.certification_list && !f.certification_elsewhere && where.get(f.fact_id) !== section);
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = offered.filter((f) => words.every((w) => f.label.toLowerCase().includes(w)));
  const free = shown.filter((f) => !where.has(f.fact_id));
  const toggle = (id: string, on: boolean) => {
    setNone(false);
    setPicked((p) => {
      const next = new Set(p);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Move facts to {section}</DialogTitle>
        </DialogHeader>
        <Input autoFocus value={find} onChange={(e) => setFind(e.target.value)} aria-label="Find a fact" placeholder="Find…" />
        <p className="text-meta text-muted-foreground">
          {shown.length ? `${count(shown.length, "fact")} ${shown.length === 1 ? "matches" : "match"}` : "No fact matches."}
          {free.length > 1 && (
            <>
              {" · "}
              <button type="button" className={LINK_INLINE} onClick={() => (setNone(false), setPicked(new Set([...picked, ...free.map((f) => f.fact_id)])))}>
                Choose all {free.length}
              </button>
            </>
          )}
        </p>
        <ul className="-mx-1 max-h-[45vh] overflow-y-auto" aria-label="Facts">
          {shown.map((f) => (
            <li key={f.fact_id}>
              <label className="flex cursor-pointer items-start gap-3 rounded-sm border-b border-border px-1 py-2 last:border-b-0 hover:bg-surface-hover">
                <Checkbox className="mt-0.5" checked={picked.has(f.fact_id)} onCheckedChange={(v) => toggle(f.fact_id, v === true)} />
                <span className="min-w-0 text-table">
                  <span className="block">{f.label}</span>
                  <span className="block truncate text-meta text-muted-foreground tabular-nums">
                    {f.value_text}
                    {where.has(f.fact_id) && ` · now in ${where.get(f.fact_id)}`}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <DialogFooter>
          {none && <span className="mr-auto self-center text-meta text-destructive">Choose at least one fact.</span>}
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button pending={pending} onClick={() => (picked.size ? run(() => placeFactsAction([...picked], section), onClose) : setNone(true))}>
            {picked.size ? `Move ${count(picked.size, "fact")}` : "Move facts"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** D-637. A fact's panel: the section it sits in, or Other facts; one choice moves it, with Undo on the toast. */
export function FactSectionPick({ fact_id, label, current, names, after }: { fact_id: string; label: string; current: string | null; names: readonly string[]; after: () => void }) {
  const { pending, run } = useSectionAct(after);
  return (
    <ChoiceSelect
      aria-label={`Section of ${label}`}
      value={current ?? OTHER}
      options={[{ value: OTHER, label: "Other facts" }, ...names.map((n) => ({ value: n, label: n }))]}
      onValueChange={(v) => !pending && v !== (current ?? OTHER) && run(() => placeFactsAction([fact_id], v === OTHER ? null : v))}
      className={cn("h-7 w-fit max-w-full", !current && "text-muted-foreground", pending && "opacity-60")}
    />
  );
}
const OTHER = "__other";
