"use client";

import { FileUp, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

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
}: {
  upload: Upload;
  label?: string;
  variant?: "outline" | "default";
  size?: "sm";
  /** For a header that folds to icons when narrow: the label goes screen-reader-only there. */
  labelClassName?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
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
        accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) send(file);
        }}
      />
      <Button type="button" variant={variant} size={size} disabled={pending} aria-busy={pending} onClick={() => input.current?.click()}>
        {pending ? <LoaderCircle aria-hidden className="animate-spin" /> : <FileUp aria-hidden className="size-3.5" />}
        <span className={labelClassName}>{pending ? "Reading the document" : label}</span>
      </Button>
      {error && (
        <span role="alert" className="max-w-md text-[13px] text-pretty text-gov-contradicts">
          {error}
        </span>
      )}
    </span>
  );
}
