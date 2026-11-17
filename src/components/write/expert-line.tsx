"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { label } from "@/components/rfp/labels";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import type { Contact, SubjectCover } from "@/lib/people/directory";
import type { ChosenExpert } from "@/lib/write/experts";
import { FormError } from "@/components/tsi/form-error";
import { useCanWrite } from "@/components/shell/who-can";
import { DatePicker } from "@/components/tsi/date-picker";
import { Tip } from "@/components/tsi/tip";
import { LINK_INLINE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** Name with phone and email on hover, so a call or email is one look away. */
function Who({ c, role }: { c: Contact; role?: string }) {
  const reach = [c.title, c.phone, c.email].filter(Boolean).join(" · ");
  return (
    <Tip plain text={reach || undefined}><span className="text-foreground">
      {c.name}
      {role && <span className="text-muted-foreground"> ({role})</span>}
    </span></Tip>
  );
}

/**
 * D-022. One quiet line under a question's owner: the subject area, its team, the expert and
 * their backup. While the expert is away the line says the backup covers; marking someone
 * away or back is a small inline form, recorded under the actor's name. D-537: once a person
 * chose the row's expert, the line names that choice alone; the subject area's people are a
 * suggestion and never show over it.
 */
export function ExpertLine({
  cover,
  chosen = null,
  today,
  setAway,
  inline = false,
}: {
  cover: SubjectCover | null;
  chosen?: ChosenExpert | null;
  today: string;
  setAway: (fd: FormData) => Promise<{ ok: boolean; message: string }>;
  /** On the owner's line, the subject area moves to the hover. */
  inline?: boolean;
}) {
  const router = useRouter();
  const canWrite = useCanWrite();
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState(false);
  const [until, setUntil] = useState("");
  const [error, setError] = useState<string | null>(null);
  // The person Away? applies to: the chosen expert, else the subject area's owner.
  const owner = chosen ? (chosen.kind === "person" ? chosen.contact : null) : (cover?.owner ?? null);
  const backup = chosen ? null : (cover?.backup ?? null);
  const away = owner?.away_until && owner.away_until >= today ? owner.away_until : null;
  const team = (owner ?? backup)?.department;
  const area = chosen || !cover ? null : [cover.subject ?? label(cover.domain), team].filter(Boolean).join(" · ");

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
  if (chosen && chosen.kind !== "person") {
    who = chosen.kind === "department" ? `${chosen.name} department` : "No expert";
  } else if (chosen && !owner) {
    // Chosen, then left People: the name Triage shows, and nobody to mark away.
    who = chosen.name;
  } else if (chosen && owner) {
    who = (
      <>
        <Who c={owner} />
        {away && <> (away until {day(away)})</>}
      </>
    );
  } else if (cover?.why === "owner_away" && owner && backup) {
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
          ", no backup saved"
        )}
      </>
    );
  } else if (backup) {
    who = (
      <>
        <Who c={backup} role="backup" />, no owner saved
      </>
    );
  }

  return (
    <div className={inline ? "contents" : "flex flex-col gap-1 text-table"}>
      <Tip plain text={inline ? (area ?? undefined) : undefined}><div className={inline ? "flex min-w-0 items-baseline gap-2" : "flex items-baseline gap-3"}>
        <span className="shrink-0 text-muted-foreground">Expert</span>
        <span className="min-w-0 flex-1 text-pretty text-muted-foreground">
          {!inline && area && <>{area} · </>}
          {who}
          {owner && canWrite && !editing && (
            <>
              {" "}
              <button
                type="button"
                disabled={pending}
                onClick={() => (away ? send(null) : setEditing(true))}
                className={cn(LINK_INLINE, "text-meta")}
              >
                {away ? "Mark back" : "Away?"}
              </button>
            </>
          )}
        </span>
      </div></Tip>
      {editing && owner && (
        <form
          className={`flex flex-wrap items-center gap-2 text-meta text-muted-foreground ${inline ? "basis-full" : "pl-[52px]"}`}
          onSubmit={(e) => {
            e.preventDefault();
            send(until);
          }}
        >
          <label htmlFor="away-until">{owner.name} is away through</label>
          <DatePicker id="away-until" min={today} value={until} onChange={setUntil} className="h-7 w-40 px-1.5 text-meta" />
          <SubmitButton missing={until ? null : "Choose the last day they are away."} pending={pending} keys={null} primary={false} variant="outline" className="h-6 gap-1 px-2 text-meta" hintClassName="order-last">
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
