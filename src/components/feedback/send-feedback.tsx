"use client";

import { ImagePlus, MessageSquarePlus, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { FormError } from "@/components/tsi/form-error";
import { Segmented } from "@/components/tsi/sub-nav";
import { TextLink } from "@/components/tsi/text-link";
import { Tip } from "@/components/tsi/tip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";

/**
 * D-239. Send feedback: a note to the team about Signet, from any page. Opening it takes a picture of
 * the page as the person sees it (before the box covers it), which they can keep, take off, or swap
 * for a screenshot of their own by pasting or dropping one. The note carries the page's path, title
 * and window size, so whoever answers can open the same place.
 */

const OPEN_EVENT = "signet:feedback";
const KINDS = [
  { value: "bug", label: "Something's broken" },
  { value: "idea", label: "An idea" },
] as const;
type Kind = (typeof KINDS)[number]["value"];
const PICTURE_TYPES = ["image/png", "image/jpeg"];
const MAX_BYTES = 10 * 1024 * 1024;
/** A page that takes longer than this to draw opens the box without its picture. */
const CAPTURE_MS = 8000;

/** Opens the box from anywhere in the shell (the person menu, the palette). */
export function openFeedback() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

async function pictureOfPage(): Promise<Blob | null> {
  try {
    const { domToBlob } = await import("modern-screenshot");
    const shot = domToBlob(document.body, {
      type: "image/jpeg",
      quality: 0.85,
      width: window.innerWidth,
      height: window.innerHeight,
      scale: Math.min(window.devicePixelRatio || 1, 2),
      // A lazy picture below the fold never loads, and the library waits for it: this caps that wait.
      timeout: 1500,
      // Frames (file previews) can't be drawn, and the toasts aren't the page.
      filter: (node) => !(node instanceof HTMLIFrameElement) && !(node instanceof HTMLElement && node.dataset.sonnerToaster !== undefined),
    });
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), CAPTURE_MS));
    const blob = await Promise.race([shot, timeout]);
    return blob && blob.size > 0 && blob.size <= MAX_BYTES ? blob : null;
  } catch {
    return null;
  }
}

type Sent = { ok: true; note_id: string } | { ok: false; message: string };

/** The top bar's button, and the box it opens. */
export function SendFeedback() {
  const [open, setOpen] = useState(false);
  const [taking, setTaking] = useState(false);
  const [kind, setKind] = useState<Kind>("bug");
  const [body, setBody] = useState("");
  const [picture, setPicture] = useState<Blob | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const where = useRef<{ path: string; title: string; viewport: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const ids = { body: useId() };

  const choosePicture = useCallback((blob: Blob | null) => {
    setPicture(blob);
    setPreview((old) => {
      if (old) URL.revokeObjectURL(old);
      return blob ? URL.createObjectURL(blob) : null;
    });
  }, []);

  const start = useCallback(async () => {
    if (taking) return;
    where.current = { path: `${window.location.pathname}${window.location.search}`, title: document.title, viewport: `${window.innerWidth}×${window.innerHeight}` };
    setTaking(true);
    const blob = await pictureOfPage();
    setTaking(false);
    choosePicture(blob);
    setError(null);
    setSent(false);
    setOpen(true);
  }, [taking, choosePicture]);

  useEffect(() => {
    const on = () => void start();
    window.addEventListener(OPEN_EVENT, on);
    return () => window.removeEventListener(OPEN_EVENT, on);
  }, [start]);

  const takeFile = (file: File | null | undefined) => {
    if (!file) return;
    if (!PICTURE_TYPES.includes(file.type) || file.size > MAX_BYTES) return setError("A screenshot is a PNG or JPEG of 10 MB or less.");
    setError(null);
    choosePicture(file);
  };

  const close = (next: boolean) => {
    setOpen(next);
    if (!next && sent) {
      setBody("");
      setKind("bug");
      choosePicture(null);
    }
  };

  const send = async () => {
    if (!body.trim()) return setError("Say what's wrong or what you'd like first.");
    setSending(true);
    setError(null);
    const form = new FormData();
    form.set("kind", kind);
    form.set("body", body);
    if (where.current) {
      form.set("path", where.current.path);
      form.set("page_title", where.current.title);
      form.set("viewport", where.current.viewport);
    }
    if (picture) form.set("picture", picture, picture.type === "image/png" ? "screenshot.png" : "screenshot.jpg");
    let r: Sent;
    try {
      const res = await fetch("/api/feedback", { method: "POST", body: form });
      r = (await res.json()) as Sent;
    } catch {
      r = { ok: false, message: "That feedback wasn't sent: the connection dropped. Try again." };
    }
    setSending(false);
    if (r.ok) setSent(true);
    else setError(r.message);
  };

  return (
    <>
      <Tip text="Tell the team something's broken, or what you'd like">
        <Button type="button" variant="ghost" size="sm" pending={taking} onClick={() => void start()} aria-label="Send feedback">
          <MessageSquarePlus aria-hidden />
          <span className="hidden md:inline">Feedback</span>
        </Button>
      </Tip>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent
          className="max-h-[85vh] overflow-y-auto sm:max-w-lg [&>*]:min-w-0"
          onPaste={(e) => {
            const file = [...e.clipboardData.files].find((f) => PICTURE_TYPES.includes(f.type));
            if (file) {
              e.preventDefault();
              takeFile(file);
            }
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            takeFile([...e.dataTransfer.files][0]);
          }}
        >
          {sent ? (
            <>
              <DialogHeader>
                <DialogTitle>Sent to the team</DialogTitle>
                <DialogDescription>You&rsquo;ll see their answer on My feedback, and Today shows you when it comes.</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <TextLink href="/feedback" onClick={() => close(false)} className="self-center px-3">
                  Open My feedback
                </TextLink>
                <Button type="button" onClick={() => close(false)}>
                  Done
                </Button>
              </DialogFooter>
            </>
          ) : (
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              <DialogHeader>
                <DialogTitle>Send feedback</DialogTitle>
                <DialogDescription>Goes straight to the team, with the page you&rsquo;re on. You&rsquo;ll get an answer on My feedback.</DialogDescription>
              </DialogHeader>
              <Segmented label="What is it?" options={[...KINDS]} value={kind} onValueChange={setKind} className="self-start" />
              <div className="flex flex-col gap-1.5">
                <label htmlFor={ids.body} className="text-table">
                  {kind === "bug" ? "What happened, and what did you expect?" : "What would help?"}
                </label>
                <Textarea id={ids.body} value={body} onChange={(e) => setBody(e.target.value)} rows={5} autoFocus maxLength={4000} />
              </div>
              <div className="flex flex-col gap-1.5">
                <span className="text-table">Picture</span>
                {preview ? (
                  <div className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element -- a local object URL, never a remote image */}
                    <img src={preview} alt="The picture that goes with the note" className="max-h-48 w-full rounded-sm border border-border object-contain object-top" />
                    <Button type="button" variant="secondary" size="sm" className="absolute top-1.5 right-1.5" onClick={() => choosePicture(null)}>
                      <X aria-hidden />
                      Take off
                    </Button>
                  </div>
                ) : (
                  <p className="text-meta text-pretty text-muted-foreground">No picture. Paste a screenshot here, drop one in, or add one.</p>
                )}
                <div>
                  <Button type="button" variant="ghost" size="sm" onClick={() => fileInput.current?.click()}>
                    <ImagePlus aria-hidden />
                    {preview ? "Use another screenshot" : "Add a screenshot"}
                  </Button>
                  <input ref={fileInput} type="file" accept={PICTURE_TYPES.join(",")} className="sr-only" tabIndex={-1} onChange={(e) => (takeFile(e.target.files?.[0]), (e.target.value = ""))} />
                </div>
              </div>
              {error && <FormError className="text-pretty">{error}</FormError>}
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => close(false)}>
                  Cancel
                </Button>
                <Button type="submit" pending={sending}>
                  Send
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
