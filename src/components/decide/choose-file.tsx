"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { FormError } from "@/components/tsi/form-error";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

type Said = { ok: boolean; message: string };

/**
 * D-419. "Choose its file": a person picks which of the RFP's exhibit files goes out for one of the
 * buyer's exhibits. The app never picks one by its name. With no file on Exhibits yet, it says where to add one.
 */
export function ChooseFile({
  exhibit,
  files,
  chosen,
  hasFile,
  exhibitsHref,
  choose,
}: {
  exhibit: string;
  files: Array<{ id: string; name: string }>;
  chosen: string | null;
  /** It has a file already, from Exhibits or the library: the press changes it. */
  hasFile: boolean;
  exhibitsHref: string;
  choose: (exhibit_id: string) => Promise<Said>;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<string | null>(chosen);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      setError(null);
      if (!pick) return setError("Select a file.");
      const r = await choose(pick);
      if (!r.ok) return setError(r.message);
      toast(r.message);
      setOpen(false);
      router.refresh();
    });
  return (
    <>
      <Button
        type="button"
        size="xs"
        variant={hasFile ? "ghost" : "outline"}
        className={hasFile ? "text-muted-foreground" : undefined}
        onClick={() => {
          setPick(chosen);
          setError(null);
          setOpen(true);
        }}
      >
        {hasFile ? "Change file" : "Choose its file"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Choose the file for {exhibit}</DialogTitle>
            <DialogDescription>It goes to the buyer under the buyer&apos;s name for it.</DialogDescription>
          </DialogHeader>
          {files.length === 0 ? (
            <p className="text-body text-muted-foreground">
              This RFP has no files on Exhibits yet.{" "}
              <Link href={exhibitsHref} className="font-medium text-foreground underline underline-offset-2">
                Add one on Exhibits
              </Link>
              .
            </p>
          ) : (
            <RadioGroup aria-label={`File for ${exhibit}`} value={pick} onValueChange={(v) => setPick(String(v))} className="flex max-h-72 flex-col gap-1 overflow-y-auto">
              {files.map((f) => (
                <label key={f.id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2 hover:bg-surface-hover">
                  <RadioGroupItem value={f.id} />
                  <span className="min-w-0 break-words text-body">{f.name}</span>
                </label>
              ))}
            </RadioGroup>
          )}
          {error && <FormError>{error}</FormError>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            {files.length > 0 && (
              <Button type="button" pending={pending} onClick={save}>
                Choose
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
