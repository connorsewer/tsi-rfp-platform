"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { useKeys } from "@/components/shell/keymap";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/tsi/tip";

type Result = { ok: boolean; message: string };

const CHOICES = [
  { value: "yes", key: "y", label: "Yes" },
  { value: "no", key: "n", label: "No" },
  { value: "skip", key: "s", label: "Skip", help: "Cannot tell from what is here" },
] as const;

/** "source_passage" reads "Source passage". */
const heading = (key: string) => {
  const w = key.replace(/_/g, " ");
  return w.charAt(0).toUpperCase() + w.slice(1);
};

function Value({ value }: { value: unknown }) {
  if (Array.isArray(value))
    return (
      <ul className="flex list-disc flex-col gap-1 pl-5 text-body">
        {value.map((v, i) => (
          <li key={i} className="text-pretty">
            {typeof v === "string" ? v : JSON.stringify(v)}
          </li>
        ))}
      </ul>
    );
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return <p className="rounded-sm bg-surface-subtle px-4 py-3 text-body text-pretty whitespace-pre-line">{text}</p>;
}

/**
 * One case: what Jev read and the question it was asked, answered with one key.
 * Y yes, N no, S skip, U undoes the last. Jev's own answer is never shown, so the label is the
 * person's own.
 */
export function LabelCase({
  item,
  line,
  canUndo,
  keys = true,
  label,
  undo,
}: {
  item: { id: string; question: string; state: Record<string, unknown> };
  /** What the line does, in words: "Marks a draft as committing TSI". */
  line: string;
  canUndo: boolean;
  /** Y N S U label from the keyboard. One form on a page owns them; a second sits beside it with them off. */
  keys?: boolean;
  label: (fd: FormData) => Promise<Result>;
  undo: () => Promise<Result>;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [chosen, setChosen] = useState<string | null>(null);

  const pick = (value: string) => {
    if (pending) return;
    setChosen(value);
    const fd = new FormData();
    fd.set("case_id", item.id);
    fd.set("label", value);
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
      ...CHOICES.map((c, i) => ({ keys: c.key, label: i === 0 ? "Yes, no, skip (Y N S)" : undefined, run: () => pick(c.value), enabled: keys })),
      { keys: "u", label: "Undo the last label", run: back, enabled: keys && canUndo },
    ],
    { layer: "page", group: "Label reads" },
  );

  return (
    <form onSubmit={(e) => e.preventDefault()} className="flex max-w-3xl flex-col gap-5">
      <p className="text-table text-muted-foreground">{line}</p>
      {Object.entries(item.state).map(([key, value]) => (
        <section key={key} aria-label={heading(key)} className="flex flex-col gap-1.5">
          <h2 className="text-table text-muted-foreground">{heading(key)}</h2>
          <Value value={value} />
        </section>
      ))}
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-table text-pretty">{item.question}</legend>
        <div className="flex flex-wrap gap-2">
          {CHOICES.map((c) => (
            <Tip key={c.value} text={`${"help" in c && c.help ? `${c.help} · ` : ""}${c.key.toUpperCase()}`}><Button type="button" variant={c.value === "skip" ? "ghost" : "secondary"} pending={pending && chosen === c.value} onClick={() => pick(c.value)}>
              {c.label}
            </Button></Tip>
          ))}
        </div>
      </fieldset>
      {canUndo && (
        <div>
          <Tip text="Undo · U">
            <Button type="button" variant="link" size="xs" onClick={back} className="h-auto px-0 text-table font-normal">
              Undo the last label
            </Button>
          </Tip>
        </div>
      )}
    </form>
  );
}

/**
 * After the last read is labeled the form is gone, but its label can still be undone: this link, and U.
 * The pair card beside it turns its own U off while this is mounted (LabelPair `undoKey`).
 */
export function UndoLastRead({ undo }: { undo: () => Promise<Result> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const back = () =>
    start(async () => {
      const r = await undo();
      if (!r.ok) toast.error(r.message);
      else router.refresh();
    });
  useKeys([{ keys: "u", label: "Undo the last read label", run: back, enabled: !pending }], { layer: "page", group: "Label reads" });
  return (
    <Tip text="Undo · U">
      <Button type="button" variant="link" size="xs" pending={pending} onClick={back} className="h-auto px-0 text-table font-normal">
        Undo the last read
      </Button>
    </Tip>
  );
}
