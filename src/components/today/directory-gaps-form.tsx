"use client";

import { count } from "@/lib/format/count";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { label } from "@/components/rfp/labels";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { Button } from "@/components/ui/button";
import type { DirectoryGap, LeaverWork } from "@/lib/people/directory";
import { ActBar, DetailScroll } from "./act-parts";
import { FormError } from "@/components/tsi/form-error";

type Act = (fd: FormData) => Promise<{ ok: boolean; message: string }>;


const areaName = (g: DirectoryGap) => [g.subject ?? label(g.domain), g.line_of_business ? label(g.line_of_business) : null].filter(Boolean).join(" · ");

/** One gap: the area, what it lacks, and a person picker that names them in one click. */
const gapKey = (g: DirectoryGap) => `${g.domain}|${g.subject}|${g.line_of_business}`;

function GapRow({ gap, people, name, busy, mine, run }: { gap: DirectoryGap; people: Array<{ id: string; name: string }>; name: Act; busy: boolean; mine: boolean; run: (act: Act, fd: FormData, key: string) => void }) {
  const [person, setPerson] = useState("");
  const role = gap.need === "owner" ? "primary" : "backup";
  const detail = gap.need === "owner" ? (gap.left.length ? `${gap.left.join(" and ")} left` : "no owner") : `owner ${gap.owner}, no backup`;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border py-2 text-table">
      <span className="min-w-0 flex-1">
        {areaName(gap)} <span className="text-muted-foreground">· {detail}</span>
      </span>
      <ChoiceSelect
        aria-label={`${gap.need === "owner" ? "Owner" : "Backup"} for ${areaName(gap)}`}
        value={person}
        onValueChange={setPerson}
        placeholder="Choose a person"
        className="w-52"
        options={people.map((p) => ({ value: p.id, label: p.name }))}
      />
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={!person || (busy && !mine)}
        pending={mine}
        onClick={() => {
          const fd = new FormData();
          fd.set("domain", gap.domain);
          fd.set("subject", gap.subject ?? "");
          fd.set("line_of_business", gap.line_of_business ?? "");
          fd.set("role", role);
          fd.set("person_id", person);
          run(name, fd, gapKey(gap));
        }}
      >
        Name {gap.need === "owner" ? "owner" : "backup"}
      </Button>
    </li>
  );
}

/**
 * D-022, directory_gaps inline. People who left with questions still in their name come first
 * (one click moves them to whoever covers the area now), then areas with no owner, then areas
 * with no backup. Each change is one event under the actor's name; the act closes when the
 * last gap is filled.
 */
export function DirectoryGapsForm({
  gaps,
  leavers,
  people,
  actorName,
  head,
  name,
  move,
}: {
  gaps: DirectoryGap[];
  leavers: LeaverWork[];
  people: Array<{ id: string; name: string }>;
  actorName: string;
  head: React.ReactNode;
  name: Act;
  move: Act;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // The row whose act is running, so its button alone shows the Spinner.
  const [running, setRunning] = useState("");
  const mine = (key: string) => pending && running === key;
  const run = (act: Act, fd: FormData, key: string) => {
    setError(null);
    setRunning(key);
    start(async () => {
      const r = await act(fd);
      if (!r.ok) return setError(r.message);
      toast(r.message);
      router.refresh();
    });
  };
  const owners = gaps.filter((g) => g.need === "owner");
  const backups = gaps.filter((g) => g.need === "backup");

  return (
    <>
      <DetailScroll>
        {head}
        {error && (
          <FormError className="mt-3">
            {error}
          </FormError>
        )}
        {leavers.length > 0 && (
          <section aria-label="People who left" className="mt-5">
            <h3 className="text-table font-semibold">Left with open work</h3>
            <ul className="mt-1">
              {leavers.map((l) => (
                <li key={l.person_id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border py-2 text-table">
                  <span className="min-w-0 flex-1">
                    {l.name}{" "}
                    <span className="text-muted-foreground">
                      · {[l.questions.length && count(l.questions.length, "open question"), l.expert_rows.length && `expert for ${count(l.expert_rows.length, "requirement")}`, l.sme_questions && `${count(l.sme_questions, "expert question")} waiting`].filter(Boolean).join(", ")}
                    </span>
                  </span>
                  {l.successor && (l.questions.length > 0 || l.expert_rows.length > 0) ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={pending && !mine(l.person_id)}
                      pending={mine(l.person_id)}
                      onClick={() => {
                        const fd = new FormData();
                        fd.set("person_id", l.person_id);
                        run(move, fd, l.person_id);
                      }}
                    >
                      Move to {l.successor.name}
                    </Button>
                  ) : (
                    <span className="text-meta text-muted-foreground">{l.questions.length ? "Name an owner for their area first" : "Draft the expert questions again for the new owner"}</span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        {owners.length > 0 && (
          <section aria-label="Subject areas without an owner" className="mt-5">
            <h3 className="text-table font-semibold">No owner</h3>
            <ul className="mt-1">
              {owners.map((g) => (
                <GapRow key={gapKey(g)} gap={g} people={people} name={name} busy={pending} mine={mine(gapKey(g))} run={run} />
              ))}
            </ul>
          </section>
        )}
        {backups.length > 0 && (
          <section aria-label="Subject areas without a backup" className="mt-5">
            <h3 className="text-table font-semibold">No backup</h3>
            <ul className="mt-1">
              {backups.map((g) => (
                <GapRow key={gapKey(g)} gap={g} people={people} name={name} busy={pending} mine={mine(gapKey(g))} run={run} />
              ))}
            </ul>
          </section>
        )}
      </DetailScroll>
      <ActBar actor={actorName} />
    </>
  );
}
