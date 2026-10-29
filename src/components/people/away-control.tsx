"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { LINK_QUIET } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";
import { FormField } from "@/components/tsi/form-field";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DatePicker } from "@/components/tsi/date-picker";

const day = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

/** D-022 on the People page: mark someone away through a day, or back. Their questions route to the backup meanwhile. */
export function AwayControl({
  personId,
  name,
  awayUntil,
  today,
  setAway,
}: {
  personId: string;
  name: string;
  awayUntil: string | null;
  today: string;
  setAway: (fd: FormData) => Promise<{ ok: boolean; message: string }>;
}) {
  const router = useRouter();
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [until, setUntil] = useState("");
  const [pending, start] = useTransition();
  const away = awayUntil && awayUntil >= today ? awayUntil : null;

  const send = (value: string | null) => {
    const fd = new FormData();
    fd.set("person_id", personId);
    fd.set("until", value ?? "");
    start(async () => {
      const r = await setAway(fd);
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      setEditing(false);
      setUntil("");
      router.refresh();
    });
  };

  // A dialog, not an inline form: a narrow Away column stays as narrow as its link.
  const editor = (
    <Dialog open={editing} onOpenChange={setEditing}>
      <DialogContent className="sm:max-w-sm">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (until && !pending) send(until);
          }}
        >
          <DialogHeader>
            <DialogTitle>Mark {name} away</DialogTitle>
          </DialogHeader>
          <FormField label="Last day away" hint="Their questions go to the backup until then.">
            <DatePicker id={id} min={today} value={until} onChange={setUntil} autoFocus />
          </FormField>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <SubmitButton missing={until ? null : `Choose the last day ${name} is away.`} pending={pending} keys={null} primary={false} hintClassName="self-center sm:order-first sm:mr-auto">
              Save
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
  return (
    <span className="relative flex items-center justify-end gap-2">
      {editor}
      {away ? (
        <>
          <span className="font-semibold whitespace-nowrap text-foreground tabular-nums">
            Away through {day(away)}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            pending={pending}
            onClick={() => send(null)}
          >
            Back now
          </Button>
        </>
      ) : (
        // Rule 7: an act every row repeats is one quiet link (ink, underlined, blue on hover), so the person's name stays the row's one blue link (P-23).
        <button
          type="button"
          onClick={() => setEditing(true)}
          aria-label={`Mark ${name} away`}
          className={cn(
            LINK_QUIET,
            "px-2.5 whitespace-nowrap",
          )}
        >
          Mark away
        </button>
      )}
    </span>
  );
}
