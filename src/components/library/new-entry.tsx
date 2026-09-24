"use client";

import { LoaderCircle, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { RichTextEditor } from "@/components/tsi/rich-text-editor";
import { useDiscardConfirm } from "@/components/tsi/discard-confirm";

/** A library entry written by hand: a question and its answer. It opens on its own page once saved. */
export function NewEntry({ create }: { create: (input: { title: string; body: string }) => Promise<{ ok: boolean; message: string; id?: string }> }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const ids = { title: useId(), body: useId() };
  const ready = title.trim() && body.trim();

  const submit = () => {
    if (!ready || pending) return;
    start(async () => {
      const r = await create({ title, body });
      if (!r.ok || !r.id) return setError(r.message);
      toast(r.message);
      setOpen(false);
      setTitle("");
      setBody("");
      router.push(`/content/${r.id}`);
    });
  };

  const { ask, dialog } = useDiscardConfirm();
  return (
    <>
      {dialog}
      <Button variant="outline" onClick={() => setOpen(true)}>
        <Plus aria-hidden className="size-3.5" />
        New entry
      </Button>
      <Sheet
        open={open}
        onOpenChange={async (next) => {
          if (!next && (title.trim() || body.trim()) && !(await ask("Close and discard this entry?"))) return;
          setOpen(next);
          setError(null);
        }}
      >
        <SheetContent side="right" className="gap-0 data-[side=right]:w-sheet-wide overflow-y-auto p-0">
          <SheetHeader className="border-b border-border px-5 py-4">
            <SheetTitle>New library entry</SheetTitle>
            <SheetDescription className="text-table">
              Saved as version 1 under your name and unreviewed, like anything imported. Send it for review or record trust from its page.
            </SheetDescription>
          </SheetHeader>
          <form
            className="flex flex-col gap-4 px-5 py-4"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
          >
            <div className="flex flex-col gap-1.5">
              <label htmlFor={ids.title} className="text-table font-medium">
                Question or heading
              </label>
              <input
                id={ids.title}
                autoFocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Does TSI support single sign-on?"
                className="h-(--control-h) rounded-sm border border-border-strong bg-surface px-2 text-table focus-visible:outline-2 focus-visible:outline-focus"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label id={`${ids.body}-label`} htmlFor={ids.body} className="text-table font-medium">
                Answer
              </label>
              <RichTextEditor id={ids.body} ariaLabelledBy={`${ids.body}-label`} value={body} onChange={setBody} contentClassName="min-h-64" />
              <p className="text-xs text-tertiary">Topics are tagged from the words, the same way the import tags them.</p>
            </div>
            {error && (
              <p role="alert" className="text-table text-gov-contradicts">
                {error}
              </p>
            )}
            <div className="flex items-center gap-3">
              <Button type="submit" disabled={!ready || pending} aria-busy={pending}>
                {pending && <LoaderCircle aria-hidden className="animate-spin" />}
                Save entry
                <KbdHint onDark>⌘↵</KbdHint>
              </Button>
              {!ready && <span className="text-xs text-tertiary">Write the question and the answer.</span>}
            </div>
          </form>
        </SheetContent>
      </Sheet>
    </>
  );
}
