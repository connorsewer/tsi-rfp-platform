"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { RichTextEditor } from "@/components/tsi/rich-text-editor";
import { useDiscardConfirm } from "@/components/tsi/discard-confirm";
import { FIX_MARKED_HEADING } from "@/lib/text/rich";
import { FormError } from "@/components/tsi/form-error";

/** A library entry written by hand: a question and its answer. It opens on its own page once saved. */
export function NewEntry({
  create,
  open: openProp,
  onOpenChange,
}: {
  create: (input: { title: string; body: string }) => Promise<{ ok: boolean; message: string; id?: string }>;
  /** Given, a menu opens the sheet and the button is left out. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const router = useRouter();
  const [ownOpen, setOwnOpen] = useState(false);
  const open = openProp ?? ownOpen;
  const setOpen = (next: boolean) => (onOpenChange ? onOpenChange(next) : setOwnOpen(next));
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [headingProblem, setHeadingProblem] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const ids = { title: useId(), body: useId() };
  const missing = !title.trim() && !body.trim() ? "Write the question and the answer." : !title.trim() ? "Write the question." : !body.trim() ? "Write the answer." : null;

  const submit = () => {
    if (missing || pending) return;
    if (headingProblem) return setError(FIX_MARKED_HEADING);
    start(async () => {
      const r = await create({ title, body });
      if (!r.ok || !r.id) return setError(r.message);
      toast(r.message);
      setOpen(false);
      setTitle("");
      setBody("");
      setHeadingProblem(null);
      router.push(`/content/${r.id}`);
    });
  };

  const { ask, dialog } = useDiscardConfirm();
  return (
    <>
      {dialog}
      {openProp === undefined && (
        <Button variant="outline" onClick={() => setOpen(true)}>
          <Plus aria-hidden className="size-3.5" />
          New entry
        </Button>
      )}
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
                e.currentTarget.requestSubmit();
              }
            }}
          >
            <div className="flex flex-col gap-1.5">
              <label htmlFor={ids.title} className="text-table">
                Question or heading
              </label>
              <input
                id={ids.title}
                autoFocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Does TSI support single sign-on?"
                className="h-(--control-h) rounded-sm border border-border-strong bg-surface px-2 text-table focus-visible:focus-ring"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label id={`${ids.body}-label`} htmlFor={ids.body} className="text-table">
                Answer
              </label>
              <RichTextEditor id={ids.body} ariaLabelledBy={`${ids.body}-label`} value={body} onChange={(md, problem) => { setBody(md); setHeadingProblem(problem); }} contentClassName="min-h-64" />
              <p className="text-meta text-tertiary">Topics are tagged from the words, the same way the import tags them.</p>
            </div>
            {error && (
              <FormError>
                {error}
              </FormError>
            )}
            <div className="flex items-center gap-3">
              <SubmitButton missing={missing} pending={pending} primary={false}>
                Save entry
              </SubmitButton>
            </div>
          </form>
        </SheetContent>
      </Sheet>
    </>
  );
}
