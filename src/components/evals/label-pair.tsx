"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { useKeys } from "@/components/shell/keymap";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/tsi/tip";

type Result = { ok: boolean; message: string };

const CHOICES = [
  { value: "supports", key: "y", label: "Supports", help: "The passage says it" },
  { value: "says_nothing", key: "n", label: "Says nothing", help: "The passage does not say it" },
  { value: "contradicts", key: "c", label: "Contradicts", help: "The passage says the opposite" },
  { value: "skip", key: "s", label: "Skip", help: "Cannot tell, or not a real claim" },
] as const;

/**
 * D-116. One pair, labeled with one key: Y supports, N says nothing, C contradicts, S skip, U
 * undoes the last. The next pair loads as soon as the label is saved.
 */
export function LabelPair({
  pair,
  canUndo,
  keys = true,
  undoKey = true,
  label,
  undo,
}: {
  pair: { id: string; claim: string; passage: string; source: string };
  canUndo: boolean;
  /** Y N C S U label from the keyboard. One form on a page owns them; a second sits beside it with them off. */
  keys?: boolean;
  /** U undoes the last pair. Off while the reads card above holds an undo of its own, so U never undoes an old pair by surprise. The Undo link still works. */
  undoKey?: boolean;
  label: (fd: FormData) => Promise<Result>;
  undo: () => Promise<Result>;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [chosen, setChosen] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const ref = useRef<HTMLFormElement>(null);

  const pick = (value: string) => {
    if (pending) return;
    setChosen(value);
    const fd = new FormData();
    fd.set("pair_id", pair.id);
    fd.set("label", value);
    fd.set("note", note);
    start(async () => {
      const r = await label(fd);
      if (!r.ok) {
        toast.error(r.message);
        setChosen(null);
      } else router.refresh();
    });
  };
  const back = () =>
    start(async () => {
      const r = await undo();
      if (!r.ok) toast.error(r.message);
      else router.refresh();
    });

  useKeys(
    [
      ...CHOICES.map((c, i) => ({ keys: c.key, label: i === 0 ? "Supports, says nothing, contradicts, skip (Y N C S)" : undefined, run: () => pick(c.value), enabled: keys })),
      { keys: "u", label: "Undo the last label", run: back, enabled: keys && undoKey && canUndo },
    ],
    { layer: "page", group: "Label pairs" },
  );

  return (
    <form ref={ref} onSubmit={(e) => e.preventDefault()} className="flex max-w-3xl flex-col gap-5">
      <section aria-labelledby="claim-h" className="flex flex-col gap-1.5">
        <h2 id="claim-h" className="text-table text-muted-foreground">
          The sentence
        </h2>
        <p className="text-body text-pretty">{pair.claim}</p>
      </section>
      <section aria-labelledby="passage-h" className="flex flex-col gap-1.5">
        <h2 id="passage-h" className="text-table text-muted-foreground">
          The passage, from <span className="text-foreground">{pair.source.length > 90 ? `${pair.source.slice(0, 88).trimEnd()}…` : pair.source}</span>
        </h2>
        <p className="rounded-sm bg-surface-subtle px-4 py-3 text-body text-pretty whitespace-pre-line">{pair.passage}</p>
      </section>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-table">Does the passage support the sentence?</legend>
        <div className="flex flex-wrap gap-2">
          {CHOICES.map((c) => (
            <Tip key={c.value} text={`${c.help} · ${c.key.toUpperCase()}`}><Button type="button" variant={c.value === "skip" ? "ghost" : "secondary"} pending={pending && chosen === c.value} onClick={() => pick(c.value)}>
              {c.label}
            </Button></Tip>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <input
          name="note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          aria-label="Note on this pair (optional)"
          placeholder="Note (optional)"
          className="h-8 w-72 rounded-sm border border-border bg-surface px-2 text-table outline-none focus-visible:focus-ring"
        />
        {canUndo && (
          <Tip text={undoKey ? "Undo · U" : "Undo"}>
            <Button type="button" variant="link" size="xs" onClick={back} className="h-auto px-0 text-table font-normal">
              Undo the last label
            </Button>
          </Tip>
        )}
      </div>
    </form>
  );
}
