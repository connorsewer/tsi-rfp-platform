"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { GateForm } from "@/components/extract/gate-form";
import { SuggestedPasses, type GateRow } from "@/components/extract/suggested-passes";
import { encode } from "@/components/tsi/governance-map";
import { Button } from "@/components/ui/button";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import { ActBar, DetailScroll } from "./act-parts";

const H3 = "text-[13px] font-semibold";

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

  const index = Math.max(0, gates.findIndex((g) => g.gate.gate_id === currentId));
  const current = gates[index] ?? null;
  const passes = gates.filter((g) => g.gate.classification === "pass_candidate");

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
          <details className="mt-6 max-w-2xl border-t border-border pt-4">
            <summary className="cursor-pointer text-[13px] text-link underline decoration-link/40 underline-offset-2 select-none hover:decoration-link">
              Record the {passes.length} likely passes together
            </summary>
            <div className="mt-3">
              <SuggestedPasses
                rfpId={rfpId}
                actorId={actorId}
                actorName={actorName}
                passes={passes}
                recordPasses={recordPasses}
                onRecorded={(done) => {
                  const left = gates.filter((g) => !done.includes(g.gate.gate_id));
                  if (left.length === 0) {
                    router.replace(nextHref, { scroll: false });
                    return;
                  }
                  if (done.includes(current.gate.gate_id)) setCurrentId(left[0].gate.gate_id);
                  router.refresh();
                }}
              />
            </div>
          </details>
        )}
      </DetailScroll>
      <ActBar actor={actorName} note={<>Each gate records as <span className="text-foreground">{actorName}</span></>}>
        {gates.length > 1 && (
          <Button type="button" variant="ghost" onClick={() => setCurrentId(gates[(index + 1) % gates.length].gate.gate_id)}>
            Skip this gate
          </Button>
        )}
      </ActBar>
    </div>
  );
}
