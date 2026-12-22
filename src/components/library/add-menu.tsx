"use client";

import { FilePlus2, FileUp, PenLine, Send, Tags } from "lucide-react";
import { useRef, useState } from "react";
import { UploadCopy } from "@/components/export/upload-copy";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { AddDocument } from "./add-document";
import { AddProposal, type AddProposalResult } from "./add-proposal";
import { NewEntry } from "./new-entry";
import { CLEANUP_EVENT } from "./cleanup-line";
import { countGrouped } from "@/lib/format/count";

type Result = { ok: boolean; message: string; id?: string };

export type AddActsProps = {
  create: (input: { title: string; body: string }) => Promise<Result>;
  add: (fd: FormData) => Promise<Result>;
  upload: (fd: FormData) => Promise<{ ok: boolean; message: string; href?: string }>;
  /** D-254. */
  addProposal: (fd: FormData) => Promise<AddProposalResult>;
  /** D-380: null hides the box. */
  approver?: string | null;
  buyers?: readonly string[];
  /** The menu offers the run only when there are some. */
  untagged?: number;
  reread?: number;
};

/** Rule 10. The sheets live outside the menu, so they outlast it closing. */
export function useAddActs(acts: AddActsProps | null | undefined): { items: React.ReactNode; dialogs: React.ReactNode } {
  const [open, setOpen] = useState<"entry" | "document" | "proposal" | null>(null);
  const file = useRef<HTMLInputElement>(null);
  if (!acts) return { items: null, dialogs: null };
  const { create, add, upload, addProposal, buyers = [], untagged = 0, reread = 0, approver = null } = acts;
  return {
    items: (
      <>
        <DropdownMenuItem onClick={() => setOpen("entry")}>
          <PenLine aria-hidden />
          New entry
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => setOpen("document")}>
          <FilePlus2 aria-hidden />
          Add documents
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => setOpen("proposal")}>
          <Send aria-hidden />
          Add a submitted proposal
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => file.current?.click()}>
          <FileUp aria-hidden />
          Upload from Word
        </DropdownMenuItem>
        {(untagged > 0 || reread > 0) && (
          <DropdownMenuItem onClick={() => window.dispatchEvent(new Event(CLEANUP_EVENT))}>
            <Tags aria-hidden />
            {untagged > 0 ? `Tag ${countGrouped(untagged, "entry", "entries")}` : `Read ${countGrouped(reread, "flagged date", "flagged dates")} again`}
          </DropdownMenuItem>
        )}
      </>
    ),
    dialogs: (
      <>
        <NewEntry create={create} open={open === "entry"} onOpenChange={(next) => setOpen(next ? "entry" : null)} />
        <AddDocument add={add} trigger="none" open={open === "document"} onOpenChange={(next) => setOpen(next ? "document" : null)} />
        <AddProposal add={addProposal} buyers={buyers} approver={approver} open={open === "proposal"} onOpenChange={(next) => setOpen(next ? "proposal" : null)} />
        <UploadCopy upload={upload} label="Upload from Word" inputRef={file} />
      </>
    ),
  };
}
