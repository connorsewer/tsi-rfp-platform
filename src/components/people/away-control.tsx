"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/tsi/date-picker";

const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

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

  if (editing) {
    return (
      <form
        className="flex flex-wrap items-center justify-end gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (until && !pending) send(until);
        }}
      >
        <label htmlFor={id} className="sr-only">
          Last day {name} is away
        </label>
        <DatePicker id={id} min={today} value={until} onChange={setUntil} autoFocus className="h-7 w-40 px-1.5" />
        <SubmitButton missing={until ? null : `Pick the last day ${name} is away.`} pending={pending} keys={null} primary={false} className="h-7 gap-1" hintClassName="order-last basis-full text-right">
          Save
        </SubmitButton>
        <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </form>
    );
  }
  return away ? (
    <span className="flex items-center justify-end gap-2">
      <span className="font-semibold whitespace-nowrap text-foreground tabular-nums">Away through {day(away)}</span>
      <Button type="button" size="sm" variant="outline" pending={pending} onClick={() => send(null)}>
        Back now
      </Button>
    </span>
  ) : (
    // Rule 7: an act every row repeats is a quiet text button; the rows that differ (away) carry the weight.
    <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(true)} aria-label={`Mark ${name} away`}>
      Mark away
    </Button>
  );
}
