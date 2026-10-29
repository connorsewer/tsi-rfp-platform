"use client";

import { Upload } from "lucide-react";
import { useId, useRef, useState } from "react";
import { uploadExhibits } from "@/app/rfps/[rfp_id]/exhibits/actions";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { figureIds, wordParagraphs } from "@/lib/exhibits/figures";
import { exhibitFileUrl } from "@/lib/exhibits/read";
import { plainText } from "@/lib/text/rich";
import { cn } from "@/lib/utils";
import { useFigureActs, useFigures } from "./answer-figure";

/**
 * D-233: "Put a graphic in the answer", in a written answer's acts row, worded apart from Tie an
 * exhibit. Pick a picture already on the RFP or upload one, choose the paragraph it goes after (or
 * the end), then Put it in, with the shared toast and Undo.
 */

const PICTURES = ".png,.jpg,.jpeg";
const END = "end";

export function PutAGraphic({ rfpId, requirementId, label, text, open: shown, onOpenChange }: { rfpId: string; requirementId: string; label: string; text: string; /** Opened from a menu elsewhere: no link of its own. */ open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const page = useFigures();
  const [own, setOwn] = useState(false);
  const open = shown ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const [pick, setPick] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [after, setAfter] = useState(END);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const placeId = useId();
  const acts = useFigureActs(rfpId);
  const inIt = new Set(figureIds(text));
  const pictures = Object.values(page?.figures ?? {}).filter((f) => f.on && f.image && !inIt.has(f.exhibit_id));
  const paragraphs = wordParagraphs(text);
  const places = [
    ...paragraphs.map((p, i) => {
      const words = plainText(p).replace(/\s+/g, " ").trim();
      return { value: String(i + 1), label: `Paragraph ${i + 1}: ${words.length > 60 ? `${words.slice(0, 59).trimEnd()}…` : words}` };
    }),
    { value: END, label: "The end of the answer" },
  ];

  const reset = () => {
    setPick(null);
    setFile(null);
    setAfter(END);
    setError(null);
  };

  const putIn = async () => {
    if (!pick && !file) {
      setError("Pick a graphic first.");
      return;
    }
    const at = after === END ? null : Number(after);
    let id = pick;
    if (file) {
      setUploading(true);
      const form = new FormData();
      form.append("files", file);
      const r = await uploadExhibits(rfpId, form);
      setUploading(false);
      if (!r.ok || !r.exhibit_ids?.[0]) {
        setError(r.message);
        return;
      }
      id = r.exhibit_ids[0];
    }
    acts.put(requirementId, id!, at, (ok) => {
      if (!ok) return;
      setOpen(false);
      reset();
    });
  };

  return (
    <>
      {shown === undefined && (
        <button
          type="button"
          onClick={() => {
            reset();
            setOpen(true);
          }}
          className={LINK_ALONE}
        >
          Put a graphic in
        </button>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) reset();
          setOpen(next);
        }}
      >
        <DialogContent className="max-h-[85vh] sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Put a graphic in {label}&rsquo;s answer</DialogTitle>
            <DialogDescription>It sits between the paragraphs. The checks and the character count read only the words.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <p className="text-table font-medium">Graphic</p>
            {pictures.length > 0 ? (
              <ul aria-label="Pictures on this RFP" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {pictures.map((f) => (
                  <li key={f.exhibit_id}>
                    <button
                      type="button"
                      aria-pressed={pick === f.exhibit_id}
                      onClick={() => {
                        setPick(f.exhibit_id);
                        setFile(null);
                        setError(null);
                      }}
                      className={cn(
                        "flex w-full flex-col gap-1.5 rounded-sm border border-border p-1.5 text-left outline-none hover:bg-surface-hover focus-visible:focus-ring",
                        pick === f.exhibit_id && "border-ring bg-selection",
                      )}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element -- the RFP's own file, served by its route */}
                      <img src={exhibitFileUrl(rfpId, f.exhibit_id, f.version_id)} alt="" loading="lazy" className="h-20 w-full rounded-xs bg-surface object-contain" />
                      <span title={f.name} className="line-clamp-2 break-words text-meta">
                        {f.name}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-table text-muted-foreground">No pictures on this RFP yet. Upload one.</p>
            )}
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <input
                ref={fileRef}
                type="file"
                accept={PICTURES}
                className="sr-only"
                tabIndex={-1}
                aria-hidden
                onChange={(ev) => {
                  const f = ev.target.files?.[0] ?? null;
                  setFile(f);
                  if (f) setPick(null);
                  setError(null);
                }}
              />
              <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
                <Upload aria-hidden className="size-3.5" />
                Upload an image
              </Button>
              {file && <span className="min-w-0 break-words text-table text-muted-foreground">{file.name}</span>}
            </span>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={placeId} className="text-table font-medium">
              Place it after
            </label>
            <ChoiceSelect id={placeId} value={after} onValueChange={setAfter} options={places} />
          </div>
          {error && (
            <p role="alert" className="text-table text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button pending={uploading || acts.pending} onClick={() => void putIn()}>
              Put it in
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
