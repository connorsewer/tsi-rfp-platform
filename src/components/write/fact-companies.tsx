"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { setCompanyValueAction, undoCompanyValueAction } from "@/app/content/facts/actions";
import { clearEvidenceCache } from "@/components/evidence/evidence-panel";
import { withAdmin } from "@/components/shell/admin-prompt";
import { useUndo } from "@/components/shell/undo";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { FactEvidence } from "@/lib/evidence/load";
import { cn } from "@/lib/utils";

const LINK = cn(LINK_ALONE, "disabled:opacity-60");

/**
 * D-547. A fact's value for each TSI company: TSI's (the registry value) first, then each company that
 * keeps its own. A company with no value of its own reads TSI's, so it is not listed; "Add a value for a
 * company" gives it one. Each change goes at once, and the toast offers Undo.
 */
export function FactCompanies({ data }: { data: FactEvidence }) {
  const { fact, companies } = data;
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const { offer } = useUndo();
  const kept = companies.filter((c) => c.value_text !== null);
  const open = companies.filter((c) => c.value_text === null);

  const save = (company: string, value_text: string | null, where: string) =>
    start(async () => {
      const r = await withAdmin(() => setCompanyValueAction({ fact_id: fact.fact_id, company, value_text, where }))();
      if (!r.ok || !r.batch) return void toast.error(r.message);
      const batch = r.batch;
      setEditing(null);
      offer({
        message: r.message,
        undo: async () => {
          const u = await withAdmin(() => undoCompanyValueAction(batch))();
          clearEvidenceCache();
          router.refresh();
          return u;
        },
      });
      router.refresh();
    });

  return (
    <section aria-labelledby="fact-companies-h" className="flex flex-col gap-2 border-t border-border pt-3">
      <h3 id="fact-companies-h" className="text-table text-muted-foreground">
        By company
      </h3>
      <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-1.5 text-table">
        <dt className="text-muted-foreground">TSI</dt>
        <dd className="min-w-0 tabular-nums">{fact.value_text}</dd>
        {kept.map((c) =>
          editing === c.company ? null : (
            <div key={c.company} className="contents">
              <dt className="text-muted-foreground">{c.name}</dt>
              <dd className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className="tabular-nums" title={c.reason ?? undefined}>
                  {c.value_text}
                </span>
                <button type="button" onClick={() => setEditing(c.company)} disabled={pending} className={LINK} aria-label={`Change the ${c.name} value`}>
                  Change
                </button>
                <button type="button" onClick={() => save(c.company, null, "")} disabled={pending} className={LINK} aria-label={`Remove the ${c.name} value, so it reads TSI's`}>
                  Remove
                </button>
              </dd>
            </div>
          ),
        )}
      </dl>
      {editing && editing !== "new" ? (
        <CompanyValueForm
          companies={companies.filter((c) => c.company === editing)}
          value={kept.find((c) => c.company === editing)?.value_text ?? ""}
          pending={pending}
          onCancel={() => setEditing(null)}
          onSave={(v) => save(v.company, v.value_text, v.where)}
        />
      ) : editing === "new" ? (
        <CompanyValueForm companies={open} value="" pending={pending} onCancel={() => setEditing(null)} onSave={(v) => save(v.company, v.value_text, v.where)} />
      ) : (
        open.length > 0 && (
          <button type="button" onClick={() => setEditing("new")} disabled={pending} className={cn(LINK, "self-start text-table")}>
            Add a value for a company
          </button>
        )
      )}
    </section>
  );
}

function CompanyValueForm({
  companies,
  value,
  pending,
  onSave,
  onCancel,
}: {
  companies: FactEvidence["companies"];
  value: string;
  pending: boolean;
  onSave: (v: { company: string; value_text: string; where: string }) => void;
  onCancel: () => void;
}) {
  const [company, setCompany] = useState(companies.length === 1 ? companies[0].company : "");
  const [next, setNext] = useState(value);
  const [where, setWhere] = useState("");
  const one = companies.length === 1 ? companies[0] : null;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ company, value_text: next, where });
      }}
    >
      {one ? (
        <p className="text-table font-semibold">{one.name}</p>
      ) : (
        <FormField label="Company">
          <ChoiceSelect value={company} onValueChange={setCompany} options={companies.map((c) => ({ value: c.company, label: c.name }))} placeholder="Choose a company" />
        </FormField>
      )}
      <FormField label="Value" hint="Library answers for this company are read again against it.">
        <Input value={next} onChange={(e) => setNext(e.target.value)} className="tabular-nums" autoFocus={!!one} />
      </FormField>
      <FormField label="Where it comes from" hint="A document or a person.">
        <Input value={where} onChange={(e) => setWhere(e.target.value)} />
      </FormField>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending || !company || !next.trim() || next.trim() === value || !where.trim()}>
          Save value
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
