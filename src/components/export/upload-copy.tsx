"use client";

import { FileUp } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type RefObject } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { FormError } from "@/components/tsi/form-error";

type Upload = (formData: FormData) => Promise<{ ok: boolean; message: string; href?: string }>;

/**
 * An edited working copy coming back from Word. Picking the file uploads it; when it
 * changed anything, the review of those changes opens. Nothing is applied until a person
 * accepts it there.
 */
export function UploadCopy({
  upload,
  label = "Upload edited copy",
  variant = "outline",
  size,
  labelClassName,
  inputRef,
  accept = ".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  reading = "the file",
}: {
  upload: Upload;
  label?: string;
  variant?: "outline" | "default";
  size?: "sm";
  /** For a header that folds to icons when narrow: the label goes screen-reader-only there. */
  labelClassName?: string;
  /** Given, a menu opens the file picker through this ref and the button is left out. */
  inputRef?: RefObject<HTMLInputElement | null>;
  /** The files the picker offers; a Word document unless said. */
  accept?: string;
  /** Said while the file is read, under a menu: "Reading the Excel file…". */
  reading?: string;
}) {
  const ownInput = useRef<HTMLInputElement>(null);
  const input = inputRef ?? ownInput;
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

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

  return (
    <span className="inline-flex flex-wrap items-center gap-3">
      <input
        ref={input}
        type="file"
        accept={accept}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) send(file);
        }}
      />
      {inputRef ? (
        pending && (
          <span role="status" className="inline-flex items-center gap-1.5 text-table text-muted-foreground">
            <Spinner />
            Reading {label === "Upload from Word" ? "the Word file" : reading}…
          </span>
        )
      ) : (
        <Button type="button" variant={variant} size={size} pending={pending} onClick={() => input.current?.click()}>
          {!pending && <FileUp aria-hidden className="size-3.5" />}
          <span className={labelClassName}>{label}</span>
        </Button>
      )}
      {error && (
        <FormError inline className="max-w-md">
          {error}
        </FormError>
      )}
    </span>
  );
}
