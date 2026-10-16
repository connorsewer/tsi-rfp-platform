"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import type { SuggestedEntry, SuggestedOwnerGroup } from "@/lib/library/owner-suggest";
import { fmt, topicLabel } from "./labels";
import { Spinner } from "@/components/ui/spinner";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useUndo } from "@/components/shell/undo";
import { undoBulk } from "@/app/content/bulk-actions";
import { LINK_ALONE } from "@/components/tsi/text-link";

type Accept = (person_id: string, content_item_ids?: string[]) => Promise<{ ok: boolean; message: string; batch_id?: string }>;
type Load = (person_id: string) => Promise<SuggestedEntry[]>;

const LINK = cn(LINK_ALONE, "disabled:opacity-60");

/** A map row with no subject area names the bare topic key; show it as the topic's name. */
const subjectWords = (s: string) => (/^[a-z_]+$/.test(s) ? topicLabel(s) : s);

/** What an entry matched on, in words a person can check. */
function matchedOn(e: SuggestedEntry): string {
  if (e.basis === "rfp" && e.rfp) return `${e.rfp.how === "answered" ? "Answered" : "Approved"} it in ${e.rfp.name} · ${subjectWords(e.subject)}`;
  return e.basis === "subject" ? `Subject area read by the tagging pass: ${e.subject}` : `Topic: ${topicLabel(e.domain)}${e.subject !== e.domain ? ` (${e.subject})` : ""}`;
}

function Row({ g, accept, load }: { g: SuggestedOwnerGroup; accept: Accept; load: Load }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [loading, startLoad] = useTransition();
  const [entries, setEntries] = useState<SuggestedEntry[] | null>(null);
  const [open, setOpen] = useState(false);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [asking, setAsking] = useState(false);
  const { offer } = useUndo();
  const listId = `owner-${g.person_id}`;

  const toggleOpen = () => {
    if (open) return setOpen(false);
    setOpen(true);
    if (!entries)
      startLoad(async () => {
        setEntries(await load(g.person_id));
      });
  };
  // Once the list is open, the button assigns what's ticked; closed, it assigns the whole group as before.
  const picked = entries && open ? entries.filter((e) => !off.has(e.id)) : null;
  const count = picked ? picked.length : g.count;

  // More than one entry asks first, naming the count; the toast's Undo takes the whole batch back.
  const assign = () =>
    start(async () => {
      const here = `${window.location.pathname}${window.location.search}`;
      const r = await accept(g.person_id, picked?.map((e) => e.id));
      setAsking(false);
      const batch = r.batch_id;
      if (r.ok && batch) offer({ message: `${r.message.replace(/\.$/, "")} to ${g.name}`, undo: () => undoBulk(batch), back: here });
      else if (r.ok) toast(r.message);
      else toast.error(r.message);
      setEntries(null);
      setOpen(false);
      setOff(new Set());
      router.refresh();
    });

  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-table font-semibold">
            {g.name}
            {g.department && <span className="font-normal text-muted-foreground">, {g.department}</span>}
          </p>
          <p className="text-meta text-pretty text-muted-foreground">
            {g.subjects.slice(0, 3).map(subjectWords).join("; ")}
            {g.subjects.length > 3 ? ` and ${g.subjects.length - 3} more` : ""}
            {g.backups.length ? ` · backup ${g.backups.join(", ")}` : " · no backup on the map"}
          </p>
          <button type="button" aria-expanded={open} aria-controls={listId} onClick={toggleOpen} className={cn(LINK, "flex w-fit items-center gap-1 text-meta")}>
            <ChevronRight aria-hidden className={cn("size-3.5 transition-transform duration-(--dur-1)", open && "rotate-90")} />
            {open ? "Hide entries" : `Check the ${fmt(g.count)} ${g.count === 1 ? "entry" : "entries"} first`}
          </button>
        </div>
        <div className="flex items-center gap-2">
          {/* No disabled control; with nothing ticked the act steps aside and says why. */}
          {count === 0 ? (
            <span className="text-meta text-muted-foreground">Tick an entry first.</span>
          ) : (
            <Button size="sm" variant="outline" pending={pending && !asking} onClick={() => (count > 1 ? setAsking(true) : assign())}>
              Assign {fmt(count)}
            </Button>
          )}
          <AlertDialog open={asking} onOpenChange={setAsking}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  Assign {fmt(count)} entries to {g.name}?
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {g.name} becomes the owner of each one, on the record under you. Undo on the toast takes all {fmt(count)} back.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <Button pending={pending} onClick={assign}>
                  Assign {fmt(count)}
                </Button>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>
      {open && (
        <div id={listId} className="flex flex-col gap-1.5">
          {loading || !entries ? (
            <p className="flex items-center gap-2 text-meta text-muted-foreground">
              <Spinner className="size-3.5" />
              Reading the entries
            </p>
          ) : (
            <>
              <p className="flex flex-wrap items-baseline gap-x-3 text-meta text-muted-foreground">
                <span className="tabular-nums">
                  {fmt(picked!.length)} of {fmt(entries.length)} ticked
                </span>
                {off.size > 0 ? (
                  <button type="button" onClick={() => setOff(new Set())} className={LINK}>
                    Tick all
                  </button>
                ) : (
                  <button type="button" onClick={() => setOff(new Set(entries.map((e) => e.id)))} className={LINK}>
                    Untick all
                  </button>
                )}
              </p>
              <ul className="max-h-96 divide-y divide-border overflow-y-auto rounded-sm border border-border bg-surface-subtle">
                {entries.map((e) => {
                  const on = !off.has(e.id);
                  const cid = `${listId}-${e.id}`;
                  return (
                    <li key={e.id} className="flex items-start gap-2.5 px-3 py-2">
                      <Checkbox
                        id={cid}
                        checked={on}
                        onCheckedChange={() => {
                          const next = new Set(off);
                          if (on) next.add(e.id);
                          else next.delete(e.id);
                          setOff(next);
                        }}
                        aria-label={`Assign ${e.title}`}
                        className="mt-0.5"
                      />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <Link href={`/content/${e.id}`} className="line-clamp-2 rounded-xs text-table outline-none hover:underline focus-visible:focus-ring">
                          {e.title}
                        </Link>
                        <span className="text-meta text-muted-foreground">{matchedOn(e)}</span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * D-042: one row per SME. Assign takes all of that person's suggested entries at once; L-18 lets
 * a person open the group first, see what each entry matched on, and untick the ones that don't fit.
 */
export function OwnerSuggestionList({ groups, accept, load }: { groups: SuggestedOwnerGroup[]; accept: Accept; load: Load }) {
  return (
    <ul className="divide-y divide-divider">
      {groups.map((g) => (
        <Row key={g.person_id} g={g} accept={accept} load={load} />
      ))}
    </ul>
  );
}

type AcceptEvery = () => Promise<{ ok: boolean; message: string; batch_id?: string }>;

/**
 * B6: every expert's suggestions in one press, for the band of the By expert card (shown with two experts or more). It asks once,
 * naming the count, and the toast's Undo takes the whole batch back.
 */
export function AssignEverySuggestion({ count, experts, accept }: { count: number; experts: number; accept: AcceptEvery }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [asking, setAsking] = useState(false);
  const { offer } = useUndo();
  const assign = () =>
    start(async () => {
      const here = `${window.location.pathname}${window.location.search}`;
      const r = await accept();
      setAsking(false);
      const batch = r.batch_id;
      if (r.ok && batch) offer({ message: r.message.replace(/\.$/, ""), undo: () => undoBulk(batch), back: here });
      else if (r.ok) toast(r.message);
      else toast.error(r.message);
      router.refresh();
    });
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setAsking(true)}>
        Assign all {fmt(count)}
      </Button>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Assign all {fmt(count)} entries to their suggested experts?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Each of the {fmt(experts)} experts becomes the owner of the entries listed under them, on the record under you. Undo on the toast takes all {fmt(count)} back.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button pending={pending} onClick={assign}>
              Assign all {fmt(count)}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
