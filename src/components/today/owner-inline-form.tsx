"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { KbdHint } from "@/components/tsi/kbd-hint";
import type { AssignOwnerResult } from "@/app/work/actions";
import { ActBar, DetailScroll } from "./act-parts";

const SELECT =
  "h-(--control-h) w-full rounded-sm border border-input bg-surface px-2 text-[13px] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

/**
 * assign_owner inline (WO-UI-06). The RFP header's OwnerForm is a dialog, so
 * Today renders the same two fields in place and posts them to the same
 * `assignOwner` action with the same field names. Nothing is preselected.
 */
export function OwnerInlineForm({
  rfpId,
  actorId,
  actorName,
  roster,
  nextHref,
  head,
  assign,
}: {
  rfpId: string;
  actorId: string;
  actorName: string;
  roster: Array<{ person_id: string; name: string }>;
  nextHref: string;
  head: React.ReactNode;
  assign: (formData: FormData) => Promise<AssignOwnerResult>;
}) {
  const [owner, setOwner] = useState("");
  const [lead, setLead] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const people = [{ person_id: actorId, name: `${actorName} (you)` }, ...roster.filter((p) => p.person_id !== actorId)];
  const ready = !!owner || !!lead;

  return (
    <form
      data-act-form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        setError(null);
        start(async () => {
          const result = await assign(formData);
          if (!result.ok) {
            setError(result.error ?? "The owner wasn't recorded.");
            return;
          }
          toast(`Assigned ${owner && lead ? "an owner and lead" : owner ? "an owner" : "a lead"} as ${actorName}`);
          router.replace(nextHref, { scroll: false });
        });
      }}
    >
      <input type="hidden" name="rfp_id" value={rfpId} />
      <input type="hidden" name="actor_id" value={actorId} />
      <DetailScroll>
        {head}
        <div className="mt-[18px] grid max-w-xl gap-4 sm:grid-cols-2">
          {(
            [
              ["opportunity_owner_id", "Opportunity owner", "Accountable for the pursuit", owner, setOwner],
              ["rfp_lead_id", "RFP lead", "Runs the response day to day", lead, setLead],
            ] as const
          ).map(([name, text, help, value, set]) => (
            <div key={name} className="grid gap-1.5">
              <label htmlFor={`today_${name}`} className="text-[13px] font-medium">
                {text}
              </label>
              <select id={`today_${name}`} name={name} value={value} onChange={(e) => set(e.target.value)} className={SELECT} aria-describedby={`today_${name}_help`}>
                <option value="">Choose a person</option>
                {people.map((p) => (
                  <option key={p.person_id} value={p.person_id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <p id={`today_${name}_help`} className="text-xs text-muted-foreground">
                {help}
              </p>
            </div>
          ))}
        </div>
        {error && (
          <p role="alert" className="mt-3 text-[13px] text-gov-contradicts">
            {error}
          </p>
        )}
      </DetailScroll>
      <ActBar actor={actorName}>
        {!ready && <span className="text-xs text-muted-foreground">Choose an owner, a lead, or both</span>}
        <Button type="submit" data-primary-act disabled={pending || !ready} aria-busy={pending}>
          {pending ? "Assigning…" : "Assign owner and lead"}
          <KbdHint onDark>⌘↵</KbdHint>
        </Button>
      </ActBar>
    </form>
  );
}
