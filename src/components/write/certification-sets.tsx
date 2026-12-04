"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { setCertificationAction, undoCompanyValueAction, undoFactValueAction } from "@/app/content/facts/actions";
import { clearEvidenceCache } from "@/components/evidence/evidence-panel";
import { useZone } from "@/components/shell/zone";
import { withAdmin } from "@/components/shell/admin-prompt";
import { useUndo } from "@/components/shell/undo";
import { LINK_ALONE } from "@/components/tsi/text-link";
import type { FactEvidence } from "@/lib/evidence/load";
import type { CertificationShown } from "@/lib/facts/certification-text";
import { monthDayYear } from "@/lib/format/date";
import { STATUS_WORDS } from "@/lib/governance/standards";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { US_SET_NAME } from "@/lib/facts/company-value-words";
import { CertificationForm, type CertificationInput } from "./certification-form";

const LINK = cn(LINK_ALONE, "disabled:opacity-60");


/**
 * D-602. A certification fact's position in each set: TSI U.S. and each company that keeps its own (TSI
 * Canada). A set with no position says so, with Add; a company's position says who set it and where it
 * comes from, with Change. Each save offers Undo on its toast. TSI U.S. is changed here as well, so a
 * person finds every set, and the company they mean, in one place.
 */
export function CertificationSets({ data }: { data: FactEvidence }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const zone = useZone();
  const { offer } = useUndo();
  const standard = data.standard;
  if (!standard) return null;

  const save = (company: string | null, v: CertificationInput) =>
    start(async () => {
      const r = await withAdmin(() => setCertificationAction({ ...v, company }))();
      if (!r.ok) return void toast.error(r.message);
      setEditing(null);
      const batch = r.batch;
      if (batch)
        offer({
          message: r.message,
          undo: async () => {
            const u = await withAdmin(() => (company ? undoCompanyValueAction(batch) : undoFactValueAction(batch)))();
            clearEvidenceCache();
            router.refresh();
            return u;
          },
        });
      else toast(r.message);
      clearEvidenceCache();
      router.refresh();
    });

  const sets: Array<{ key: string; company: string | null; name: string; position: CertificationShown | null; by?: string }> = [
    { key: "TSI", company: null, name: US_SET_NAME, position: data.certification },
    ...data.sets.map((s) => ({
      key: s.company,
      company: s.company,
      name: s.name,
      position: s.position,
      by: s.position ? `Set by ${actorName(s.position.set_by)}, ${monthDayYear(s.position.set_at, zone)}${s.position.source ? ` · from ${s.position.source}` : ""}` : undefined,
    })),
  ];

  return (
    <section aria-labelledby="certification-sets-h" className="flex flex-col gap-2 border-t border-border pt-3">
      <h3 id="certification-sets-h" className="text-table text-muted-foreground">
        By set
      </h3>
      {sets.map((s) =>
        editing === s.key ? (
          <div key={s.key} className="flex flex-col gap-2">
            <p className="text-table">{s.name}</p>
            <CertificationForm current={s.position} standards={s.position ? undefined : [standard]} pending={pending} onCancel={() => setEditing(null)} onSave={(v) => save(s.company, v)} />
          </div>
        ) : (
          <dl key={s.key} className="grid grid-cols-[96px_1fr] gap-x-3 text-table">
            <dt className="text-muted-foreground">{s.name}</dt>
            <dd className="flex min-w-0 flex-col">
              <span className="flex flex-wrap items-baseline gap-x-2">
                {s.position ? (
                  <span>
                    <span className="text-foreground">{STATUS_WORDS[s.position.status]}</span>
                    {s.position.extras && <span className="text-muted-foreground"> {s.position.extras}</span>}
                  </span>
                ) : (
                  <span className="text-muted-foreground">Not in this set</span>
                )}
                {/* Every set, TSI U.S. included, is added to or changed here: the one place a certification changes. */}
                {/* Only a person who can change Facts sees Change or Add; a viewer reads the set. */}
                {data.can_edit === true && (
                  <button type="button" disabled={pending} className={LINK} onClick={() => setEditing(s.key)} aria-label={`${s.position ? "Change" : "Add"} ${standard.name} for ${s.name}`}>
                    {s.position ? "Change" : "Add"}
                  </button>
                )}
              </span>
              {s.by && <span className="text-meta text-muted-foreground">{s.by}</span>}
            </dd>
          </dl>
        ),
      )}
      {/* Design SHOULD 5: the expert and the checks below are the fact's, so they cover every set. */}
      <p className="text-meta text-muted-foreground">The expert and the checks below cover every set.</p>
    </section>
  );
}
