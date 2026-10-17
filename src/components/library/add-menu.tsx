"use client";

import { ChevronDown, FilePlus2, FileUp, PenLine, Plus, Tags } from "lucide-react";
import { useRef, useState } from "react";
import { UploadCopy } from "@/components/export/upload-copy";
import { buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AddDocument } from "./add-document";
import { NewEntry } from "./new-entry";
import { CLEANUP_EVENT } from "./cleanup-line";
import { countGrouped } from "@/lib/format/count";

type Result = { ok: boolean; message: string; id?: string };

/**
 * One "Add" menu on the Library header. Each item opens a sheet, dialog or file picker.
 */
export function AddMenu({
  create,
  add,
  upload,
  untagged = 0,
}: {
  create: (input: { title: string; body: string }) => Promise<Result>;
  add: (fd: FormData) => Promise<Result>;
  upload: (fd: FormData) => Promise<{ ok: boolean; message: string; href?: string }>;
  /** Entries the AI cleanup would tag (never tagged or changed since); the menu offers the run only when there are some. */
  untagged?: number;
}) {
  const [open, setOpen] = useState<"entry" | "document" | null>(null);
  const file = useRef<HTMLInputElement>(null);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger className={buttonVariants({ variant: "outline" })}>
          <Plus aria-hidden className="size-3.5" />
          Add
          <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-52">
          <DropdownMenuItem onClick={() => setOpen("entry")}>
            <PenLine aria-hidden />
            New entry
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setOpen("document")}>
            <FilePlus2 aria-hidden />
            Add a document
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => file.current?.click()}>
            <FileUp aria-hidden />
            Upload from Word
          </DropdownMenuItem>
          {untagged > 0 && (
            <DropdownMenuItem onClick={() => window.dispatchEvent(new Event(CLEANUP_EVENT))}>
              <Tags aria-hidden />
              Tag {countGrouped(untagged, "entry", "entries")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <NewEntry create={create} open={open === "entry"} onOpenChange={(next) => setOpen(next ? "entry" : null)} />
      <AddDocument add={add} trigger="none" open={open === "document"} onOpenChange={(next) => setOpen(next ? "document" : null)} />
      <UploadCopy upload={upload} label="Upload from Word" inputRef={file} />
    </>
  );
}
