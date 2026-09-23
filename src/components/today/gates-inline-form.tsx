"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { GateForm } from "@/components/extract/gate-form";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import type { RequirementView } from "@/lib/extract/requirements-view";
import { cn } from "@/lib/utils";
import { ActBar, DetailScroll } from "./act-parts";

type GateRow = RequirementView & { gate: NonNullable<RequirementView["gate"]> };

const H3 = "text-[13px] font-semibold";
const CHECKBOX = "size-4 shrink-0 accent-primary outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus";

/**
 * decide_gates inline. One gate at a time through the Requirements page's own GateForm
 * (same action, same rules: a disposition and a reason, by name), the gates that need
 * judgment first. Below it, the suggested passes can be settled together: nothing is
 * checked until the person checks it, and the one rationale they write is recorded on
 * every gate, each as its own decision under their name.
 */
export function GatesInlineForm({
  rfpId,
  actorId,
  actorName,
  gates,
  nextHref,
  head,
  record,
  recordPasses,
}: {
  rfpId: string;
  actorId: string;
  actorName: string;
  gates: GateRow[];
  nextHref: string;
  head: React.ReactNode;
  record: (rfp_id: string, formData: FormData) => Promise<GateActionResult>;
  recordPasses: (rfp_id: string, formData: FormData) => Promise<GateActionResult>;
}) {
  const ids = useId();
  const router = useRouter();
  const [currentId, setCurrentId] = useState(gates[0]?.gate.gate_id ?? "");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const index = Math.max(0, gates.findIndex((g) => g.gate.gate_id === currentId));
  const current = gates[index] ?? null;
  const passes = gates.filter((g) => g.gate.classification === "pass_candidate");
  const picked = passes.filter((g) => checked.has(g.gate.gate_id));
  const missing = picked.length === 0 ? "Check the gates to record" : !notes.trim() ? "Say what settled them" : null;

  function moveOn(leaving: string) {
    const rest = gates.filter((g) => g.gate.gate_id !== leaving);
    if (rest.length === 0) {
      router.replace(nextHref, { scroll: false });
      return;
    }
    setCurrentId(rest[Math.min(index, rest.length - 1)]?.gate.gate_id ?? "");
  }

  if (!current) return null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DetailScroll>
        {head}
        <section aria-labelledby={`${ids}-one`} className="mt-[18px] flex max-w-2xl flex-col gap-3">
          <div className="flex items-baseline gap-2">
            <h3 id={`${ids}-one`} className={H3}>
              {current.label}
              <span className="font-normal text-muted-foreground"> · {current.gate.category}</span>
            </h3>
            <span className="ml-auto text-xs text-muted-foreground tabular-nums">
              {index + 1} of {gates.length}
            </span>
          </div>
          <p className="text-[15px] leading-6 text-pretty">{current.text}</p>
          <p className="text-[13px] text-pretty text-muted-foreground">
            <span className="text-foreground">Why the system suggests {encode("gate_classification", current.gate.classification).label.toLowerCase()}:</span> {current.gate.rationale}
          </p>
          {current.gate.citations.slice(0, 2).map((c) => (
            <blockquote key={c.id} className="border-l-2 border-border pl-3 text-[13px] text-pretty">
              {c.excerpt && <span>&ldquo;{c.excerpt}&rdquo; </span>}
              <span className="text-xs text-muted-foreground">{c.label}</span>
            </blockquote>
          ))}
          <div data-act-form className="pt-1">
            <GateForm
              key={current.gate.gate_id}
              rfpId={rfpId}
              gateId={current.gate.gate_id}
              current={current.gate.disposition}
              suggested={current.gate.classification}
              actorId={actorId}
              actorName={actorName}
              record={record}
              onRecorded={() => moveOn(current.gate.gate_id)}
            />
          </div>
        </section>

        {passes.length > 1 && (
          <section aria-labelledby={`${ids}-many`} className="mt-6 flex max-w-2xl flex-col gap-3 border-t border-border pt-4">
            <div>
              <h3 id={`${ids}-many`} className={H3}>
                Or record the {passes.length} likely passes together
              </h3>
              <p className="mt-0.5 text-xs text-pretty text-muted-foreground">Check the ones you&rsquo;ve read. Each is recorded as its own pass under your name, with the rationale below.</p>
            </div>
            <div className="flex items-center gap-3 text-[13px]">
              <button type="button" className="text-link underline-offset-2 hover:underline" onClick={() => setChecked(new Set(passes.map((g) => g.gate.gate_id)))}>
                Check all {passes.length}
              </button>
              {checked.size > 0 && (
                <button type="button" className="text-link underline-offset-2 hover:underline" onClick={() => setChecked(new Set())}>
                  Clear
                </button>
              )}
            </div>
            <ul className="flex max-h-72 flex-col overflow-y-auto rounded-sm border border-border">
              {passes.map((g) => {
                const on = checked.has(g.gate.gate_id);
                return (
                  <li key={g.gate.gate_id} className="border-b border-border last:border-b-0">
                    <label className={cn("flex cursor-pointer items-start gap-2.5 px-3 py-2 text-[13px]", on ? "bg-selection" : "hover:bg-surface-hover")}>
                      <input
                        type="checkbox"
                        className={cn(CHECKBOX, "mt-0.5")}
                        checked={on}
                        onChange={() =>
                          setChecked((prev) => {
                            const next = new Set(prev);
                            if (next.has(g.gate.gate_id)) next.delete(g.gate.gate_id);
                            else next.add(g.gate.gate_id);
                            return next;
                          })
                        }
                      />
                      <span className="w-12 shrink-0 font-medium tabular-nums">{g.label}</span>
                      <span className="min-w-0 flex-1 text-pretty">
                        {g.text}
                        <span className="mt-0.5 block text-xs text-muted-foreground">{g.gate.rationale}</span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${ids}-notes`} className="text-[13px] font-medium">
                Rationale for the checked gates
              </label>
              <Textarea id={`${ids}-notes`} value={notes} onChange={(e) => setNotes(e.target.value)} className="min-h-14" rows={2} placeholder="Standard capabilities TSI meets today; checked against the current SOC 2 and insurance certificates" />
            </div>
            {error && (
              <p role="alert" className="text-[13px] text-gov-contradicts">
                {error}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="outline"
                disabled={!!missing || pending}
                aria-busy={pending}
                onClick={() => {
                  const fd = new FormData();
                  for (const g of picked) fd.append("gate_id", g.gate.gate_id);
                  fd.set("decided_by", actorId);
                  fd.set("notes", notes.trim());
                  setError(null);
                  start(async () => {
                    const r = await recordPasses(rfpId, fd);
                    if (!r.ok) {
                      setError(r.message);
                      router.refresh();
                      return;
                    }
                    toast(`${r.message.replace(/\.$/, "")} as ${actorName}`);
                    const left = gates.length - picked.length;
                    setChecked(new Set());
                    setNotes("");
                    if (left === 0) {
                      router.replace(nextHref, { scroll: false });
                      return;
                    }
                    if (checked.has(current.gate.gate_id)) setCurrentId(gates.find((g) => !checked.has(g.gate.gate_id))?.gate.gate_id ?? "");
                    router.refresh();
                  });
                }}
              >
                {pending && <LoaderCircle aria-hidden className="animate-spin" />}
                Record {picked.length || ""} as pass
              </Button>
              <span className="text-xs text-muted-foreground">
                Records as <b className="font-medium text-foreground">{actorName}</b>
                {missing ? ` · ${missing}` : ""}
              </span>
            </div>
          </section>
        )}
      </DetailScroll>
      <ActBar actor={actorName} note={<>Each gate records as <span className="text-foreground">{actorName}</span></>}>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {[...new Set(gates.map((g) => g.gate.classification))].map((c) => (
            <GovernanceChip key={c} {...encode("gate_classification", c)} label={`${gates.filter((g) => g.gate.classification === c).length} ${encode("gate_classification", c).label.toLowerCase()}`} suggested />
          ))}
        </span>
        {gates.length > 1 && (
          <Button type="button" variant="ghost" onClick={() => setCurrentId(gates[(index + 1) % gates.length].gate.gate_id)}>
            Skip this gate
          </Button>
        )}
      </ActBar>
    </div>
  );
}
