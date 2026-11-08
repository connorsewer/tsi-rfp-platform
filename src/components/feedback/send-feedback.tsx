"use client";

import { ImagePlus, MessageSquarePlus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { FormError } from "@/components/tsi/form-error";
import { Segmented } from "@/components/tsi/sub-nav";
import { TextLink } from "@/components/tsi/text-link";
import { Tip } from "@/components/tsi/tip";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { HIT_AREA, HIT_Y } from "@/components/ui/hit-area";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { withinLimit } from "./within-limit";
import { PICTURE_MAX_BYTES, PICTURE_MAX_MB } from "@/lib/feedback/limits";

export const PICTURE_REFUSED = `A screenshot is a PNG or JPEG of ${PICTURE_MAX_MB} MB or less.`;

/**
 * D-239. Send feedback: a note to the team about Signet, from any page. Opening it takes a picture of
 * the page as the person sees it (the box itself left out), which they can keep, take off, or swap
 * for a screenshot of their own by pasting or dropping one. The note carries the page's path, title
 * and window size, so whoever answers can open the same place.
 *
 * D-344: the box opens at once and the picture comes in beside it. Waiting for the picture first left
 * the button busy for good when the picture code was slow to load (Nikki, 28 Oct).
 */

const OPEN_EVENT = "signet:feedback";
const KINDS = [
  { value: "bug", label: "Something is broken" },
  { value: "idea", label: "An idea" },
] as const;
type Kind = (typeof KINDS)[number]["value"];
const PICTURE_TYPES = ["image/png", "image/jpeg"];
/** Opens the box from anywhere in the shell (the person menu, the palette). */
export function openFeedback() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

/** One limit for loading the picture code and drawing the page: past it, the box goes on without a picture. */
export const CAPTURE_MS = 8000;

/** The picture code, loaded once: when the browser is idle after a page opens, or on the first press. */
let screenshotCode: Promise<typeof import("modern-screenshot")> | null = null;
let codeLoaded = false;
const loadScreenshotCode = () =>
  (screenshotCode ??= import("modern-screenshot").then(
    (m) => ((codeLoaded = true), m),
    (e) => ((screenshotCode = null), Promise.reject(e)),
  ));

/** The box and its overlay, which open while the picture is drawn and must not be in it; and the toasts, which aren't the page. */
const notThePage = (node: Node) =>
  node instanceof HTMLIFrameElement ||
  (node instanceof HTMLElement && (node.dataset.sonnerToaster !== undefined || node.dataset.slot === "dialog-overlay" || node.dataset.slot === "dialog-content" || node.dataset.slot === "dialog-portal"));

async function pictureOfPage(): Promise<Blob | null> {
  const blob = await withinLimit(async () => {
    const { domToBlob } = await loadScreenshotCode();
    return domToBlob(document.body, {
      type: "image/jpeg",
      quality: 0.85,
      width: window.innerWidth,
      height: window.innerHeight,
      scale: Math.min(window.devicePixelRatio || 1, 2),
      // A lazy picture below the fold never loads, and the library waits for it: this caps that wait.
      timeout: 1500,
      // Frames (file previews) can't be drawn.
      filter: (node) => !notThePage(node),
    });
  }, CAPTURE_MS);
  // A load still hanging when time ran out is let go, so the next press asks the server again.
  if (!codeLoaded) screenshotCode = null;
  return blob && blob.size > 0 && blob.size <= PICTURE_MAX_BYTES ? blob : null;
}

type Sent = { ok: true; note_id: string } | { ok: false; message: string };

/** The top bar's button, and the box it opens. */
export function SendFeedback() {
  const [open, setOpen] = useState(false);
  const [shooting, setShooting] = useState<"taking" | "failed" | null>(null);
  const [kind, setKind] = useState<Kind>("bug");
  const [body, setBody] = useState("");
  const [picture, setPicture] = useState<Blob | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const where = useRef<{ path: string; title: string; viewport: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const ids = { body: useId() };
  const router = useRouter();

  const choosePicture = useCallback((blob: Blob | null) => {
    setPicture(blob);
    setPreview((old) => {
      if (old) URL.revokeObjectURL(old);
      return blob ? URL.createObjectURL(blob) : null;
    });
  }, []);

  // Which try at a picture is current: a picture that lands after the box closed, or after the person chose their own, is dropped.
  const shot = useRef(0);

  const start = useCallback(() => {
    if (open) return;
    where.current = { path: `${window.location.pathname}${window.location.search}`, title: document.title, viewport: `${window.innerWidth}×${window.innerHeight}` };
    const mine = ++shot.current;
    choosePicture(null);
    setShooting("taking");
    setError(null);
    setOpen(true);
    void pictureOfPage().then((blob) => {
      if (shot.current !== mine) return;
      choosePicture(blob);
      setShooting(blob ? null : "failed");
    });
  }, [open, choosePicture]);

  useEffect(() => {
    const on = () => start();
    window.addEventListener(OPEN_EVENT, on);
    return () => window.removeEventListener(OPEN_EVENT, on);
  }, [start]);

  // The picture code loads while the browser is idle, so the first press does not wait for it.
  useEffect(() => {
    const load = () => void loadScreenshotCode().catch(() => {});
    if ("requestIdleCallback" in window) {
      const id = window.requestIdleCallback(load, { timeout: 10_000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(load, 3000);
    return () => clearTimeout(id);
  }, []);

  /** A picture the person chose, or none: the try still running stops counting. */
  const ownPicture = (blob: Blob | null) => {
    shot.current += 1;
    setShooting(null);
    choosePicture(blob);
  };

  const takeFile = (file: File | null | undefined) => {
    if (!file) return;
    if (!PICTURE_TYPES.includes(file.type) || file.size > PICTURE_MAX_BYTES) return setError(PICTURE_REFUSED);
    setError(null);
    ownPicture(file);
  };


  const send = async () => {
    if (!body.trim()) return setError("Say what is wrong or what you would like first.");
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
      r = { ok: false, message: "That feedback was not sent: the connection was lost. Try again." };
    }
    setSending(false);
    if (!r.ok) return setError(r.message);
    setOpen(false);
    setBody("");
    setKind("bug");
    ownPicture(null);
    // Today shows the person when the team answers (the feedback_answered act), so the toast can say only that it went.
    toast("Sent to the team.", { action: { label: "Open My feedback", onClick: () => router.push("/feedback") } });
  };

  return (
    <>
      <Tip text="Tell the team something is broken, or what you would like">
        <Button type="button" variant="ghost" size="sm" onClick={start} aria-label="Send feedback" className={cn(HIT_AREA, "pointer-coarse:h-7 pointer-coarse:min-h-0")}>
          <MessageSquarePlus aria-hidden />
          <span className="hidden md:inline">Feedback</span>
        </Button>
      </Tip>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) shot.current += 1;
        }}
      >
        <DialogContent
          className="max-h-[85vh] sm:max-w-lg"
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
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <DialogHeader>
              <DialogTitle>Send feedback</DialogTitle>
              <DialogDescription>
                Goes straight to the team, with the page you are on. Their answer comes to{" "}
                <TextLink inline href="/feedback" onClick={() => setOpen(false)}>
                  My feedback
                </TextLink>
                , and Today shows you when it does.
              </DialogDescription>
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
              {/* One height in every state, so Send stays where it was when the picture comes in (D-344). */}
              <div className="flex h-48 flex-col" role="status">
                {preview ? (
                  // The picture keeps its own size, so the box never shows empty space beside it.
                  // eslint-disable-next-line @next/next/no-img-element -- a local object URL, never a remote image
                  <img src={preview} alt="The picture that goes with the note" className="h-auto max-h-full w-auto max-w-full self-start rounded-sm border border-border" />
                ) : shooting === "taking" ? (
                  <div className="flex flex-col gap-1 text-meta text-muted-foreground">
                    <p className="flex items-center gap-2">
                      <Spinner className="size-3.5" />
                      Taking a picture of the page.
                    </p>
                    <p className="text-pretty">If you send now, the note goes without the picture.</p>
                  </div>
                ) : (
                  <p className="text-meta text-pretty text-muted-foreground">
                    {shooting === "failed" ? "No picture was taken. You can paste a screenshot here, or add one." : "No picture. You can paste a screenshot here, or add one."}
                  </p>
                )}
              </div>
              {/* Two rows of acts on a narrow box in every state, so the picture's second act does not move Send. */}
              <div className="flex flex-wrap content-start gap-1 max-sm:min-h-[3.75rem]">
                {preview && (
                  <Button type="button" variant="ghost" size="sm" className={HIT_Y} onClick={() => ownPicture(null)}>
                    <X aria-hidden />
                    Remove picture
                  </Button>
                )}
                <Button type="button" variant="ghost" size="sm" className={HIT_Y} onClick={() => fileInput.current?.click()}>
                  <ImagePlus aria-hidden />
                  {preview ? "Use another screenshot" : "Add a screenshot"}
                </Button>
                <input ref={fileInput} type="file" accept={PICTURE_TYPES.join(",")} className="sr-only" tabIndex={-1} onChange={(e) => (takeFile(e.target.files?.[0]), (e.target.value = ""))} />
              </div>
            </div>
            {error && <FormError className="text-pretty">{error}</FormError>}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" pending={sending}>
                Send
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
