"use client";

import { FileDown, FileUp } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { RADIO_RING } from "@/components/tsi/human-act";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { count } from "@/lib/format/count";
import { cn } from "@/lib/utils";
import { FormError } from "@/components/tsi/form-error";
import { Tip } from "@/components/tsi/tip";

type Upload = (formData: FormData) => Promise<{ ok: boolean; message: string; href?: string }>;

/** One way to take answers out: its words and the questions it takes. `ids` empty is the whole draft. */
export interface WordScopeOption {
  key: string;
  label: string;
  ids: string[];
  count: number;
}

const DOCX = ".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/**
 * Writer view W3: take some of the proposal out to Word and bring it back, from the Document.
 * The file is the working copy Export has always made (each answer in a grey box), narrowed to
 * the writer's sections, one section or the whole draft, with the margin notes as Word comments.
 * "Mark these as being edited by me in Word" marks those sections for everyone until the file comes back; it's
 * a marker, not a lock. Bringing it back is the same upload as Export's, and dropping the file
 * anywhere on the page does it too: each changed answer opens as a proposed change to accept.
 */
export function WordDesk({ rfpId, mine, sections, all, notes, upload }: { rfpId: string; mine: WordScopeOption | null; sections: WordScopeOption[]; all: WordScopeOption; notes: number; upload: Upload }) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<"mine" | "section" | "all">(mine ? "mine" : "all");
  const [section, setSection] = useState(sections[0]?.key ?? "");
  const [withNotes, setWithNotes] = useState(notes > 0);
  const [out, setOut] = useState(true);
  const picked = scope === "mine" && mine ? mine : scope === "section" ? (sections.find((s) => s.key === section) ?? all) : all;

  const params = new URLSearchParams(picked.ids.map((r) => ["requirement", r]));
  if (withNotes && notes) params.set("notes", "1");
  if (out) params.set("out", "1");
  const href = `/rfps/${rfpId}/export/word${params.size ? `?${params}` : ""}`;

  const input = useRef<HTMLInputElement>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const send = (file: File) => {
    const fd = new FormData();
    fd.set("file", file);
    setError(null);
    start(async () => {
      const r = await upload(fd);
      if (input.current) input.current.value = "";
      if (!r.ok) return setError(r.message);
      toast(r.message);
      if (r.href) router.push(r.href);
      else router.refresh();
    });
  };
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  });

  // A Word file dropped anywhere on the page comes back the same way as one picked with the button.
  useEffect(() => {
    let depth = 0;
    const files = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
    const enter = (e: DragEvent) => {
      if (!files(e)) return;
      depth++;
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (!files(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const over = (e: DragEvent) => {
      if (files(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const file = e.dataTransfer?.files[0];
      if (!file) return;
      if (!/\.docx$/i.test(file.name)) return setError("That is not a Word file. Drop the .docx you took out from here.");
      sendRef.current(file);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);

  const choice = (value: typeof scope, label: string, meta: string, extra?: React.ReactNode) => (
    <label className={cn("flex cursor-pointer items-start gap-2.5 rounded-sm px-2 py-1.5 text-table", scope === value && "bg-selection")}>
      <input type="radio" name={`${id}-scope`} value={value} checked={scope === value} onChange={() => setScope(value)} className={cn("mt-1 size-4", RADIO_RING)} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-baseline justify-between gap-3">
          <span>{label}</span>
          <span className="text-meta text-tertiary tabular-nums">{meta}</span>
        </span>
        {extra}
      </span>
    </label>
  );

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger render={<Button type="button" variant="outline" size="sm" />}>
            <FileDown aria-hidden className="size-3.5" />
            Work in Word
          </DialogTrigger>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Work on this in Word</DialogTitle>
              <DialogDescription>Each answer sits in a grey box in the file; write inside it. Bring the file back here and every change waits for you to accept it.</DialogDescription>
            </DialogHeader>
            <fieldset className="flex flex-col gap-0.5">
              <legend className="mb-1.5 text-meta text-muted-foreground">What to take</legend>
              {mine && choice("mine", "My sections", `${mine.label} · ${count(mine.count, "answer")}`)}
              {sections.length > 1 &&
                choice(
                  "section",
                  "One section",
                  count(sections.find((s) => s.key === section)?.count ?? 0, "answer"),
                  scope === "section" && <ChoiceSelect aria-label="Section" value={section} onValueChange={setSection} options={sections.map((s) => ({ value: s.key, label: s.label }))} />,
                )}
              {choice("all", "The whole draft", count(all.count, "answer"))}
            </fieldset>
            <div className="flex flex-col gap-2.5">
              {notes > 0 && (
                <label className="flex cursor-pointer items-start gap-2.5 text-table">
                  <Checkbox className="mt-0.5" checked={withNotes} onCheckedChange={(v) => setWithNotes(v === true)} />
                  <span className="flex flex-col">
                    Put the margin notes in as Word comments
                    <span className="text-meta text-tertiary">Sentences without a source, and statements TSI&rsquo;s records do not support, stay marked in the Word file.</span>
                  </span>
                </label>
              )}
              <label className="flex cursor-pointer items-start gap-2.5 text-table">
                <Checkbox className="mt-0.5" checked={out} onCheckedChange={(v) => setOut(v === true)} />
                <span className="flex flex-col">
                  Mark these as being edited by me in Word
                  <span className="text-meta text-tertiary">The Document says they&rsquo;re in Word with you until you bring the file back. Nobody is locked out.</span>
                </span>
              </label>
            </div>
            <DialogFooter>
              <a
                href={href}
                download
                onClick={() => {
                  setOpen(false);
                  // The marker is written as the file is made; read the page again once it has been.
                  if (out) setTimeout(() => router.refresh(), 1500);
                }}
                className={buttonVariants({ variant: "default" })}
              >
                Download {count(picked.count, "answer")}
              </a>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <input
          ref={input}
          type="file"
          accept={DOCX}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) send(file);
          }}
        />
        <Tip text={"Or drop the file anywhere on the page"}><Button type="button" variant="outline" size="sm" pending={pending} onClick={() => input.current?.click()}>
          {!pending && <FileUp aria-hidden className="size-3.5" />}
          Bring back from Word
        </Button></Tip>
        {error && (
          <FormError inline className="max-w-md text-table">
            {error}
          </FormError>
        )}
      </div>
      {(dragging || pending) && (
        <div aria-hidden={!pending} className="pointer-events-none fixed inset-3 z-50 grid place-items-center rounded-lg border-2 border-dashed border-activity bg-background/80 backdrop-blur-sm">
          <p role={pending ? "status" : undefined} className="flex items-center gap-2 rounded-md bg-surface px-4 py-3 text-body shadow-overlay">
            {pending ? (
              <>
                <Spinner />
                Reading the Word file…
              </>
            ) : (
              "Drop the Word file to bring it back"
            )}
          </p>
        </div>
      )}
    </>
  );
}
