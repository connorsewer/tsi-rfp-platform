"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { label } from "@/components/rfp/labels";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import type { Contact, SubjectCover } from "@/lib/people/directory";
import { FormError } from "@/components/tsi/form-error";
import { useCanWrite } from "@/components/shell/who-can";

const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** Name with phone and email on hover, so a call or email is one look away. */
function Who({ c, role }: { c: Contact; role?: string }) {
  const reach = [c.title, c.phone, c.email].filter(Boolean).join(" · ");
  return (
    <span title={reach || undefined} className="text-foreground">
      {c.name}
      {role && <span className="text-muted-foreground"> ({role})</span>}
    </span>
  );
}

/**
 * D-022. One quiet line under a question's owner: the subject area, its team, the expert and
 * their backup. While the expert is away the line says the backup covers; marking someone
 * away or back is a small inline form, recorded under the actor's name.
 */
export function ExpertLine({
  cover,
  today,
  setAway,
  inline = false,
}: {
  cover: SubjectCover;
  today: string;
  setAway: (fd: FormData) => Promise<{ ok: boolean; message: string }>;
  /** Audit W-12: on the owner's line, the subject area moves to the hover. */
  inline?: boolean;
}) {
  const router = useRouter();
  const canWrite = useCanWrite();
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState(false);
  const [until, setUntil] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { owner, backup } = cover;
  const away = owner?.away_until && owner.away_until >= today ? owner.away_until : null;
  const team = (owner ?? backup)?.department;
  const area = [cover.subject ?? label(cover.domain), team].filter(Boolean).join(" · ");

  const send = (value: string | null) => {
    if (!owner || pending) return;
    const fd = new FormData();
    fd.set("person_id", owner.person_id);
    fd.set("until", value ?? "");
    setError(null);
    start(async () => {
      const r = await setAway(fd);
      if (!r.ok) return setError(r.message);
      toast(r.message);
      setEditing(false);
      setUntil("");
      router.refresh();
    });
  };

  let who: React.ReactNode;
  if (cover.why === "owner_away" && owner && backup) {
    who = (
      <>
        <Who c={owner} /> is away until {day(away!)}. <Who c={backup} role="backup" /> covers.
      </>
    );
  } else if (owner) {
    who = (
      <>
        <Who c={owner} />
        {away && <> (away until {day(away)})</>}
        {backup ? (
          <>
            , backup <Who c={backup} />
          </>
        ) : (
          ", no backup on file"
        )}
      </>
    );
  } else if (backup) {
    who = (
      <>
        <Who c={backup} role="backup" />, no owner on file
      </>
    );
  }

  return (
    <div className={inline ? "contents" : "flex flex-col gap-1 text-table"}>
      <div className={inline ? "flex min-w-0 items-baseline gap-2" : "flex items-baseline gap-3"} title={inline ? area : undefined}>
        <span className="shrink-0 text-muted-foreground">Expert</span>
        <span className="min-w-0 flex-1 text-pretty text-muted-foreground">
          {!inline && <>{area} · </>}
          {who}
          {owner && canWrite && !editing && (
            <>
              {" "}
              <button
                type="button"
                disabled={pending}
                onClick={() => (away ? send(null) : setEditing(true))}
                className="text-meta text-link underline-offset-2 hover:underline focus-visible:focus-ring"
              >
                {away ? "Mark back" : "Away?"}
              </button>
            </>
          )}
        </span>
      </div>
      {editing && owner && (
        <form
          className={`flex flex-wrap items-center gap-2 text-meta text-muted-foreground ${inline ? "basis-full" : "pl-[52px]"}`}
          onSubmit={(e) => {
            e.preventDefault();
            send(until);
          }}
        >
          <label htmlFor="away-until">{owner.name} is away through</label>
          <input
            id="away-until"
            type="date"
            min={today}
            value={until}
            onChange={(e) => setUntil(e.target.value)}
            className="h-7 rounded-sm border border-border-strong bg-surface px-1.5 text-meta focus-visible:focus-ring"
          />
          <SubmitButton missing={until ? null : "Pick the last day they're away."} pending={pending} keys={null} primary={false} variant="outline" className="h-6 gap-1 px-2 text-meta" hintClassName="order-last">
            Save
          </SubmitButton>
          <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </form>
      )}
      {error && <FormError className={`text-meta ${inline ? "basis-full" : "pl-[52px]"}`}>{error}</FormError>}
    </div>
  );
}
