"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { label } from "@/components/rfp/labels";
import { Button } from "@/components/ui/button";
import type { DirectoryGap, LeaverWork } from "@/lib/people/directory";
import { ActBar, DetailScroll } from "./act-parts";

type Act = (fd: FormData) => Promise<{ ok: boolean; message: string }>;

const SELECT =
  "h-7 min-w-0 max-w-[220px] rounded-sm border border-input bg-surface px-1.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const areaName = (g: DirectoryGap) => [g.subject ?? label(g.domain), g.line_of_business ? label(g.line_of_business) : null].filter(Boolean).join(" · ");

/** One gap: the area, what it lacks, and a person picker that names them in one click. */
function GapRow({ gap, people, name, busy, run }: { gap: DirectoryGap; people: Array<{ id: string; name: string }>; name: Act; busy: boolean; run: (act: Act, fd: FormData) => void }) {
  const [person, setPerson] = useState("");
  const role = gap.need === "owner" ? "primary" : "backup";
  const detail = gap.need === "owner" ? (gap.left.length ? `${gap.left.join(" and ")} left` : "no owner") : `owner ${gap.owner}, no backup`;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border py-2 text-[13px]">
      <span className="min-w-0 flex-1">
        {areaName(gap)} <span className="text-muted-foreground">· {detail}</span>
      </span>
      <select aria-label={`${gap.need === "owner" ? "Owner" : "Backup"} for ${areaName(gap)}`} value={person} onChange={(e) => setPerson(e.target.value)} className={SELECT}>
        <option value="">Choose a person</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={busy || !person}
        onClick={() => {
          const fd = new FormData();
          fd.set("domain", gap.domain);
          fd.set("subject", gap.subject ?? "");
          fd.set("line_of_business", gap.line_of_business ?? "");
          fd.set("role", role);
          fd.set("person_id", person);
          run(name, fd);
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
  const run = (act: Act, fd: FormData) => {
    setError(null);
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
          <p role="alert" className="mt-3 text-[13px] text-gov-contradicts">
            {error}
          </p>
        )}
        {leavers.length > 0 && (
          <section aria-label="People who left" className="mt-5">
            <h3 className="text-[13px] font-semibold">Left with open work</h3>
            <ul className="mt-1">
              {leavers.map((l) => (
                <li key={l.person_id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border py-2 text-[13px]">
                  <span className="min-w-0 flex-1">
                    {l.name}{" "}
                    <span className="text-muted-foreground">
                      · {[l.questions.length && plural(l.questions.length, "open question"), l.sme_questions && `${plural(l.sme_questions, "SME question")} waiting`].filter(Boolean).join(", ")}
                    </span>
                  </span>
                  {l.successor && l.questions.length > 0 ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={pending}
                      onClick={() => {
                        const fd = new FormData();
                        fd.set("person_id", l.person_id);
                        run(move, fd);
                      }}
                    >
                      Move to {l.successor.name}
                    </Button>
                  ) : (
                    <span className="text-xs text-muted-foreground">{l.questions.length ? "Name an owner for their area first" : "Draft the SME questions again for the new owner"}</span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        {owners.length > 0 && (
          <section aria-label="Subject areas without an owner" className="mt-5">
            <h3 className="text-[13px] font-semibold">No owner</h3>
            <ul className="mt-1">
              {owners.map((g) => (
                <GapRow key={`${g.domain}|${g.subject}|${g.line_of_business}`} gap={g} people={people} name={name} busy={pending} run={run} />
              ))}
            </ul>
          </section>
        )}
        {backups.length > 0 && (
          <section aria-label="Subject areas without a backup" className="mt-5">
            <h3 className="text-[13px] font-semibold">No backup</h3>
            <ul className="mt-1">
              {backups.map((g) => (
                <GapRow key={`${g.domain}|${g.subject}|${g.line_of_business}`} gap={g} people={people} name={name} busy={pending} run={run} />
              ))}
            </ul>
          </section>
        )}
      </DetailScroll>
      <ActBar actor={actorName} />
    </>
  );
}
