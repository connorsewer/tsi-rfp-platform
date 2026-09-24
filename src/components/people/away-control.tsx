"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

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
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (until) send(until);
        }}
      >
        <label htmlFor={id} className="sr-only">
          Last day {name} is away
        </label>
        <input
          id={id}
          type="date"
          min={today}
          value={until}
          onChange={(e) => setUntil(e.target.value)}
          className="h-7 rounded-sm border border-border-strong bg-surface px-1.5 text-[13px] focus-visible:outline-2 focus-visible:outline-focus"
        />
        <Button type="submit" size="sm" disabled={!until || pending}>
          Save
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </form>
    );
  }
  return away ? (
    <span className="flex items-center gap-2 text-[13px]">
      <span className="font-medium text-foreground">Away through {day(away)}</span>
      <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => send(null)}>
        Back now
      </Button>
    </span>
  ) : (
    <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(true)} aria-label={`Mark ${name} away`}>
      Mark away
    </Button>
  );
}
