"use client";

import { Upload } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { exhibitFileUrl, type FigureInfo } from "@/lib/exhibits/read";
import { cn } from "@/lib/utils";

/** The picture files an answer takes (D-233). */
export const PICTURE_FILES = ".png,.jpg,.jpeg";

/**
 * D-459: choosing a picture for an answer: one of the RFP's pictures, or a file to upload. Shared by
 * Put a picture in (More) and the editor's Picture, so both offer the same choice in the same words.
 */
export function PictureChoice({
  rfpId,
  pictures,
  pick,
  file,
  onPick,
  onFile,
}: {
  rfpId: string;
  pictures: FigureInfo[];
  pick: string | null;
  file: File | null;
  onPick: (exhibitId: string) => void;
  onFile: (file: File | null) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-table font-medium">Picture</p>
      {pictures.length > 0 ? (
        <ul aria-label="Pictures on this RFP" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {pictures.map((f) => (
            <li key={f.exhibit_id}>
              <button
                type="button"
                aria-pressed={pick === f.exhibit_id}
                onClick={() => onPick(f.exhibit_id)}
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
          accept={PICTURE_FILES}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(ev) => onFile(ev.target.files?.[0] ?? null)}
        />
        <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
          <Upload aria-hidden className="size-3.5" />
          Upload a picture
        </Button>
        {file && <span className="min-w-0 break-words text-table text-muted-foreground">{file.name}</span>}
      </span>
    </div>
  );
}
