"use client";

import { useId, useState } from "react";
import { uploadExhibits } from "@/app/rfps/[rfp_id]/exhibits/actions";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { figureIds, wordParagraphs } from "@/lib/exhibits/figures";
import { plainText } from "@/lib/text/rich";
import { useFigureActs, useFigures } from "./answer-figure";
import { PictureChoice } from "./picture-choice";

/**
 * D-233: "Put a picture in the answer" (D-459's one word), from the More menu of a written answer, worded apart from Tie an
 * exhibit. Pick a picture already on the RFP or upload one, choose the paragraph it goes after (or
 * the end), then Put it in, with the shared toast and Undo.
 */

const END = "end";

export function PutAPicture({ rfpId, requirementId, label, text, open, onOpenChange: setOpen }: { rfpId: string; requirementId: string; label: string; text: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const page = useFigures();
  const [pick, setPick] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [after, setAfter] = useState(END);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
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
      setError("Choose a picture first.");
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
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) reset();
          setOpen(next);
        }}
      >
        <DialogContent className="max-h-[85vh] sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Put a picture in {label}&rsquo;s answer</DialogTitle>
            <DialogDescription>It sits between the paragraphs, and the checks read only the words.</DialogDescription>
          </DialogHeader>
          <PictureChoice
            rfpId={rfpId}
            pictures={pictures}
            pick={pick}
            file={file}
            onPick={(id) => {
              setPick(id);
              setFile(null);
              setError(null);
            }}
            onFile={(f) => {
              setFile(f);
              if (f) setPick(null);
              setError(null);
            }}
          />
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
