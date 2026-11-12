"use client";

import { ChevronDown, FileDown, FileUp } from "lucide-react";
import { useRef } from "react";
import { UploadCopy } from "@/components/export/upload-copy";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

type Upload = (formData: FormData) => Promise<{ ok: boolean; message: string; href?: string }>;

/** A 44 px row on a touch screen, as the row's buttons have. */
const TOUCH_ROW = "pointer-coarse:min-h-11";

const XLSX = ".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * D-505. Work on the buyer's spreadsheet in Excel: download a working copy with every latest
 * answer, edit it, and bring it back. Each changed answer comes back as a proposed change to
 * accept. Once a copy is out, bringing it back is the main press.
 */
export function ExcelWork({ href, upload, copyOut }: { href: string; upload: Upload; copyOut: boolean }) {
  const file = useRef<HTMLInputElement>(null);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {copyOut && (
        <Button type="button" variant="outline" size="sm" onClick={() => file.current?.click()}>
          <FileUp aria-hidden className="size-3.5" />
          Bring back from Excel
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" />}>
          Work in Excel
          <ChevronDown aria-hidden className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-52">
          <DropdownMenuItem className={TOUCH_ROW} render={<a href={href} download />}>
            <FileDown aria-hidden />
            Download for Excel
          </DropdownMenuItem>
          {/* While a copy is out, the row's own button brings it back; the menu does not repeat it. */}
          {!copyOut && (
            <DropdownMenuItem className={TOUCH_ROW} onClick={() => file.current?.click()}>
              <FileUp aria-hidden />
              Bring back from Excel
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <UploadCopy upload={upload} label="Bring back from Excel" inputRef={file} accept={XLSX} reading="the Excel file" />
    </span>
  );
}
