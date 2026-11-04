"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { applyFactWordingAct, undoFactWordingAct } from "@/app/content/facts/wording-actions";
import { CHECKBOX, FIELD_LABEL, HELP, RecordsAs } from "@/components/tsi/human-act";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { DiffPart } from "@/lib/library/fact-wording";
import { cn } from "@/lib/utils";

/** One answer the sheet lists: its changes as diff lines, worked out on the server. */
export interface FixItem {
  id: string;
  title: string;
  used: string | null;
  canada: boolean;
  approved: boolean;
  sent_before: boolean;
  lines: DiffPart[][];
}

export interface FixGroup {
  fact_id: string;
  title: string;
  keeper: string | null;
  items: FixItem[];
  left: Array<{ id: string; title: string; sentence: string }>;
}

const changes = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "change" : "changes"}`;
const answers = (n: number) => `${n.toLocaleString("en-US")} library ${n === 1 ? "answer" : "answers"}`;
const facts = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "fact" : "facts"}`;

/**
 * D-379. The lead line on Library › Facts and its Fix wording sheet, for a super admin when the wording of some
 * library answers does not match a confirmed fact. Every checkbox starts clear; the person reads each change,
 * selects, and confirms. Each change is the answer's next version, and the toast's Undo puts back the words of
 * every answer nobody has edited since.
 */
export function FixWording({ groups, actorName }: { groups: FixGroup[]; actorName: string }) {
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  if (!total) return null;
  const show = (fact_id: string | null) => {
    setFocus(fact_id);
    setOpen(true);
  };
  return (
    <>
      <p className="pb-3 text-table text-muted-foreground">
        The wording of {answers(total)} does not match {facts(groups.filter((g) => g.items.length).length)}.{" "}
        <button type="button" className={LINK_ALONE} onClick={() => show(null)}>
          Review the changes
        </button>
      </p>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="gap-0 max-sm:w-full max-sm:max-w-none data-[side=right]:w-sheet-wide">
          {open && <Body groups={groups} focus={focus} actorName={actorName} onClose={() => setOpen(false)} />}
        </SheetContent>
      </Sheet>
    </>
  );
}

function Body({ groups, focus, actorName, onClose }: { groups: FixGroup[]; focus: string | null; actorName: string; onClose: () => void }) {
  const router = useRouter();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [applying, startApply] = useTransition();
  const all = [...new Set(groups.flatMap((g) => g.items.map((i) => i.id)))];
  const items = new Map(groups.flatMap((g) => g.items.map((i) => [i.id, i] as const)));
  const chosen = [...picked].map((id) => items.get(id)!).filter(Boolean);
  const backToReview = chosen.filter((i) => i.approved).length;
  const loseSent = chosen.filter((i) => i.sent_before).length;

  const set = (ids: string[], on: boolean) =>
    setPicked((s) => {
      const next = new Set(s);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const press = () => {
    if (!picked.size) return setError("Select at least one answer.");
    setError(null);
    setConfirming(true);
  };

  const apply = () => {
    if (applying) return;
    startApply(async () => {
      const r = await applyFactWordingAct({ content_item_ids: [...picked], reason });
      setConfirming(false);
      if (!r.ok) return setError(r.message);
      const batch = "batch_id" in r ? (r.batch_id as string) : null;
      toast(r.message, batch ? { duration: 15_000, action: { label: "Undo", onClick: () => void undo(batch) } } : undefined);
      router.refresh();
      onClose();
    });
  };

  const undo = async (batch: string) => {
    const r = await undoFactWordingAct(batch);
    toast(r.message);
    router.refresh();
  };

  // A disagree link opens the sheet on its own fact's group first.
  const ordered = focus ? [...groups.filter((g) => g.fact_id === focus), ...groups.filter((g) => g.fact_id !== focus)] : groups;

  return (
    <div className="flex h-full flex-col">
      <SheetHeader className="flex-row items-center gap-3 pr-12">
        <SheetTitle>Fix wording</SheetTitle>
        <button type="button" className={cn(LINK_ALONE, "ml-auto text-table")} onClick={() => set(all, picked.size < all.length)}>
          {picked.size < all.length ? `Select all ${all.length.toLocaleString("en-US")}` : "Clear all"}
        </button>
      </SheetHeader>

      <div className="min-h-0 flex-1 overflow-y-auto border-t border-border">
        {ordered.map((g) => {
          const ids = g.items.map((i) => i.id);
          const allOn = ids.length > 0 && ids.every((id) => picked.has(id));
          return (
            <section key={g.fact_id} className="border-b border-border">
              <header className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-4 pt-4 pb-2">
                <h3 className="text-table font-semibold">{g.title}</h3>
                <span className="text-meta text-muted-foreground">
                  {g.keeper ? `Kept true by ${g.keeper}` : "Nobody keeps this fact true yet"}
                  {ids.length > 0 && (
                    <>
                      {" · "}
                      <button type="button" className={LINK_ALONE} onClick={() => set(ids, !allOn)}>
                        {allOn ? "Clear this group" : "Select all in this group"}
                      </button>
                    </>
                  )}
                </span>
              </header>
              <ul className="divide-y divide-border">
                {g.items.map((i) => (
                  <li key={i.id}>
                    <label className="flex min-h-11 cursor-pointer gap-2.5 px-4 py-2.5 hover:bg-surface-hover">
                      <input type="checkbox" checked={picked.has(i.id)} onChange={(e) => set([i.id], e.target.checked)} className={`mt-0.5 ${CHECKBOX}`} />
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="text-meta text-muted-foreground">
                          <Link href={`/content/${i.id}`} target="_blank" className="line-clamp-2 text-foreground hover:underline focus-visible:focus-ring" title={i.title}>
                            {i.title}
                          </Link>
                          {i.used && ` · ${i.used}`}
                          {i.canada && " · TSI Canada"}
                          {" · Rule"}
                        </span>
                        {i.lines.map((line, n) => (
                          <span key={n} className="font-reading text-table leading-6">
                            {line.map((p, k) =>
                              p.kind === "del" ? (
                                <del key={k} className="bg-diff-del text-foreground decoration-1">
                                  {p.text}
                                </del>
                              ) : p.kind === "ins" ? (
                                <ins key={k} data-after-del={line[k - 1]?.kind === "del" || undefined} className="bg-diff-add text-foreground underline decoration-1 underline-offset-2 data-after-del:ml-1">
                                  {p.text}
                                </ins>
                              ) : (
                                <span key={k}>{p.text}</span>
                              ),
                            )}
                          </span>
                        ))}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              {g.left.length > 0 && (
                <details className="px-4 py-2.5">
                  <summary className="cursor-pointer text-meta text-muted-foreground">
                    {g.left.length === 1 ? "1 sentence no rule can change stays for an expert." : `${g.left.length.toLocaleString("en-US")} sentences no rule can change stay for an expert.`}
                  </summary>
                  <ul className="mt-2 flex flex-col gap-2">
                    {g.left.map((l, n) => (
                      <li key={n} className="text-meta">
                        <Link href={`/content/${l.id}`} target="_blank" className="hover:underline focus-visible:focus-ring">
                          {l.title}
                        </Link>
                        <span className="block font-reading text-muted-foreground">{l.sentence}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          );
        })}
      </div>

      <SheetFooter className="border-t border-border">
        {error && <FormError>{error}</FormError>}
        <Button onClick={press}>{`Apply ${changes(picked.size)}`}</Button>
      </SheetFooter>

      <AlertDialog open={confirming} onOpenChange={(v) => !applying && setConfirming(v)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{`Apply ${changes(picked.size)}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              Each answer gets a new version. An approved answer goes back to review.
              {backToReview > 0 && ` ${backToReview.toLocaleString("en-US")} of these ${backToReview === 1 ? "is" : "are"} approved now.`}
              {loseSent > 0 && ` ${loseSent.toLocaleString("en-US")} of these lose Sent before until they are sent again.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className={cn(FIELD_LABEL, "flex flex-col gap-1.5")}>
            <span>
              Why <span className="font-normal text-muted-foreground">(optional, saved to Activity)</span>
            </span>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} className="font-normal" />
          </label>
          <RecordsAs actorName={actorName} />
          <p className={HELP}>Undo puts back the words of every answer nobody has edited since.</p>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button onClick={apply}>
              {applying ? "Applying…" : `Apply ${changes(picked.size)}`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
