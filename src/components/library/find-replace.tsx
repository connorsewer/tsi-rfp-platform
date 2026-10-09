"use client";

import { CircleX } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { replaceApply, replacePreview } from "@/app/content/bulk-actions";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { FIELD_LABEL, HELP, CHECKBOX } from "@/components/tsi/human-act";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { ReplacePreview } from "@/lib/library/replace";
import { cn } from "@/lib/utils";
import { fmt } from "./labels";
import { Recorder } from "@/components/shell/signed-in";

const entries = (n: number) => `${fmt(n)} ${n === 1 ? "entry" : "entries"}`;

/**
 * D-048. Find and replace across the picked entries, or every entry the Library shows.
 * Preview first: each entry with the first place it changes, ticked, approved ones on top
 * because they go back to review. Apply writes each one's next version.
 */
export function FindReplaceSheet({ open, onOpenChange, ids, scope }: { open: boolean; onOpenChange: (v: boolean) => void; ids: string[]; scope: string }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="gap-0 data-[side=right]:w-sheet-wide">
        {open && <Body ids={ids} scope={scope} onClose={() => onOpenChange(false)} />}
      </SheetContent>
    </Sheet>
  );
}

function Body({ ids, scope, onClose }: { ids: string[]; scope: string; onClose: () => void }) {
  const router = useRouter();
  const uid = useId();
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(true);
  const [titles, setTitles] = useState(false);
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<(ReplacePreview & { key: string }) | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [previewing, startPreview] = useTransition();
  const [applying, startApply] = useTransition();
  const key = JSON.stringify([find, replace, matchCase, wholeWord, titles]);
  // An error answers for the words it came from; typing new ones clears it.
  const error = failure?.key === key ? failure.message : null;
  const setError = (message: string) => setFailure({ key, message });
  // A preview answers for the words it was made with; changing them asks for a new one.
  const fresh = preview?.key === key;

  const runPreview = () => {
    if (!find.trim() || previewing) return;
    startPreview(async () => {
      const p = await replacePreview({ ids, find, replace, matchCase, wholeWord, titles });
      if ("error" in p) {
        setPreview(null);
        return setError(p.error);
      }
      setOff(new Set());
      setPreview({ ...p, key });
    });
  };

  const picked = fresh ? preview.matches.filter((m) => !off.has(m.id)) : [];
  const backToReview = picked.filter((m) => m.approved).length;
  const apply = () => {
    if (!fresh || !picked.length || applying) return;
    startApply(async () => {
      const r = await replaceApply({ find, replace, matchCase, wholeWord, titles, note, items: picked.map((m) => ({ id: m.id, version: m.version })) });
      if (!r.ok) return setError(r.message);
      toast(r.message);
      router.refresh();
      onClose();
    });
  };

  const toggle = (id: string) => setOff((s) => {
    const next = new Set(s);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  return (
    <form
      className="flex h-full flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        if (fresh) apply();
        else runPreview();
      }}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          if (fresh) apply();
          else runPreview();
        }
      }}
    >
      <SheetHeader className="pr-12">
        <SheetTitle>Find and replace</SheetTitle>
        <SheetDescription>In {scope}. You see every change before it&rsquo;s made, and each entry keeps its old words in its history.</SheetDescription>
      </SheetHeader>

      <div className="flex flex-col gap-3 px-4 pb-3">
        <div className="grid grid-cols-2 gap-3">
          <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
            Find
            <Input autoFocus value={find} onChange={(e) => setFind(e.target.value)} placeholder="Transworld Systems Inc." className="font-normal" />
          </label>
          <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
            Replace with
            <Input value={replace} onChange={(e) => setReplace(e.target.value)} placeholder="TSI" className="font-normal" />
          </label>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-table">
          {(
            [
              ["Whole words", wholeWord, setWholeWord],
              ["Match case", matchCase, setMatchCase],
              ["Questions too", titles, setTitles],
            ] as const
          ).map(([label, on, set]) => (
            <label key={label} className="flex items-center gap-1.5">
              <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} className={CHECKBOX} />
              {label}
            </label>
          ))}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col border-t border-border">
        {!fresh ? (
          <div className="flex flex-1 flex-col items-start gap-2 px-4 py-4">
            <Button type="submit" variant="outline" disabled={!find.trim() || previewing}>
              {previewing ? "Looking" : preview ? "Preview again" : "Preview changes"}
            </Button>
            <p className={HELP}>Nothing changes until you apply.</p>
          </div>
        ) : preview.entries === 0 ? (
          <p className="px-4 py-4 text-table text-muted-foreground">
            No entry has those words{preview.files ? `. ${entries(preview.files)} on the document shelves do; their text comes from the file.` : "."}
          </p>
        ) : (
          <>
            <div className="flex items-center gap-2 px-4 py-2 text-table text-muted-foreground">
              <span>
                {fmt(preview.occurrences)} {preview.occurrences === 1 ? "place" : "places"} in {entries(preview.entries)}
                {preview.matches.length < preview.entries ? `, first ${fmt(preview.matches.length)} shown` : ""}
              </span>
              <button type="button" onClick={() => setOff(off.size ? new Set() : new Set(preview.matches.map((m) => m.id)))} className="ml-auto text-link hover:underline outline-none focus-visible:focus-ring rounded-xs">
                {off.size ? "Tick all" : "Untick all"}
              </button>
            </div>
            <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto border-y border-border">
              {preview.matches.map((m) => {
                const t = encode("trust", m.trust);
                return (
                  <li key={m.id}>
                    <label className={cn("flex cursor-pointer gap-2.5 px-4 py-2 hover:bg-surface-hover", off.has(m.id) && "opacity-60")}>
                      <input type="checkbox" checked={!off.has(m.id)} onChange={() => toggle(m.id)} className={`mt-0.5 ${CHECKBOX}`} />
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="flex items-center gap-2">
                          <Link href={`/content/${m.id}`} target="_blank" className="min-w-0 flex-1 truncate text-table hover:underline focus-visible:focus-ring" title={m.title}>
                            {m.title}
                          </Link>
                          {m.count > 1 && <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{m.count} places</span>}
                          <GovernanceChip family={t.family} label={t.label} icon={t.icon} />
                        </span>
                        <span className="font-reading text-meta leading-5 text-muted-foreground">
                          {m.context.where === "title" && <span className="text-tertiary">Question: </span>}
                          {m.context.pre}
                          <del className="bg-diff-del text-foreground decoration-1">{m.context.hit}</del>
                          {replace && <ins className="bg-diff-add text-foreground no-underline">{replace}</ins>}
                          {m.context.post}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            {preview.files > 0 && <p className="px-4 pt-2 text-meta text-muted-foreground">{entries(preview.files)} on the document shelves also match. Their text comes from the file, so change it there.</p>}
            <div className="px-4 pt-3">
              <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
                <span>
                  Why <span className="font-normal text-muted-foreground">(optional, saved on each version)</span>
                </span>
                <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="House style: TSI, not the full legal name." className="font-normal" />
              </label>
            </div>
          </>
        )}
        {error && (
          <p role="alert" className="flex items-start gap-1.5 px-4 pt-3 text-table text-gov-contradicts">
            <CircleX aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            {error}
          </p>
        )}
      </div>

      {fresh && preview.entries > 0 && (
        <SheetFooter className="border-t border-border">
          <p className="text-table text-muted-foreground">
            Records as <span className="text-foreground"><Recorder fallback="Nikki Parker" /></span>
            {backToReview > 0 && ` · ${entries(backToReview)} approved now will go back to review`}
          </p>
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={!picked.length || applying} aria-describedby={`${uid}-n`}>
              {applying ? "Changing" : `Change ${entries(picked.length)}`}
              {!applying && picked.length > 0 && <KbdHint onDark>⌘↵</KbdHint>}
            </Button>
            {!picked.length && (
              <span id={`${uid}-n`} className="text-meta text-muted-foreground">
                Tick at least one entry.
              </span>
            )}
          </div>
        </SheetFooter>
      )}
    </form>
  );
}
