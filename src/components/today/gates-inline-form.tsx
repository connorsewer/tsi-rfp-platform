"use client";

import { markRecorded, useMoveOn } from "@/components/tsi/human-act";
import { useHeldKeys, useRestore, useUndo } from "@/components/shell/undo";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { GateForm } from "@/components/extract/gate-form";
import { SuggestedPassesDisclosure, type GateRow } from "@/components/extract/suggested-passes";
import { encode } from "@/components/tsi/governance-map";
import { Button } from "@/components/ui/button";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import { ActBar, DetailScroll } from "./act-parts";

const H3 = "text-table font-semibold";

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
  gates: all,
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
  const [currentId, setCurrentId] = useState(all[0]?.gate.gate_id ?? "");
  const [restored, setRestored] = useState<{ id: string; disposition: string; notes: string } | null>(null);
  const { hold } = useUndo();
  // D-100: a gate recorded here leaves at once and waits for Undo, with its disposition and reason kept.
  const heldKeys = useHeldKeys();
  const gates = all.filter((g) => !heldKeys.includes(`gate:${g.gate.gate_id}`));
  const restore = (d: { id: string; disposition: string; notes: string }) => {
    setCurrentId(d.id);
    setRestored(d);
  };
  const act = useMoveOn(restore);
  useRestore("gate:*", restore);

  const index = Math.max(0, gates.findIndex((g) => g.gate.gate_id === currentId));
  const current = gates[index] ?? null;
  const passes = gates.filter((g) => g.gate.classification === "pass_candidate");

  function holdGate(leaving: GateRow, commit: () => Promise<GateActionResult>, data: { disposition: string; notes: string }) {
    const rest = gates.filter((g) => g.gate.gate_id !== leaving.gate.gate_id);
    const what = `Gate recorded: ${leaving.label}`;
    const kept = { id: leaving.gate.gate_id, ...data };
    if (rest.length === 0) {
      act.record(commit, { what, data: kept });
      return;
    }
    hold({ key: `gate:${leaving.gate.gate_id}`, message: what, back: `${window.location.pathname}${window.location.search}`, data: kept, commit });
    setRestored(null);
    setCurrentId(rest[Math.min(index, rest.length - 1)]?.gate.gate_id ?? "");
  }

  if (!current) return null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DetailScroll>
        {head}
        <section aria-labelledby={`${ids}-one`} className="mt-5 flex flex-col gap-3">
          <div className="flex items-baseline gap-2">
            <h3 id={`${ids}-one`} className={H3}>
              {current.label}
              <span className="font-normal text-muted-foreground"> · {current.gate.category}</span>
            </h3>
            <span className="ml-auto text-meta text-muted-foreground tabular-nums">
              {index + 1} of {gates.length}
            </span>
          </div>
          <p className="font-reading text-reading text-pretty">{current.text}</p>
          <p className="text-table text-pretty text-muted-foreground">
            <span className="text-foreground">Why the system suggests {encode("gate_classification", current.gate.classification).label.toLowerCase()}:</span> {current.gate.rationale}
          </p>
          {current.gate.citations.slice(0, 2).map((c) => (
            <blockquote key={c.id} className="border-l-2 border-border pl-3 text-table text-pretty">
              {c.excerpt && <span>&ldquo;{c.excerpt}&rdquo; </span>}
              <span className="text-meta text-muted-foreground">{c.label}</span>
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
              initial={restored?.id === current.gate.gate_id ? restored : undefined}
              hold={(commit, data) => holdGate(current, commit, data)}
            />
          </div>
        </section>

        {passes.length > 1 && (
          <SuggestedPassesDisclosure
            className="mt-6 border-t border-border pt-4"
            rfpId={rfpId}
            actorId={actorId}
            actorName={actorName}
            passes={passes}
            recordPasses={recordPasses}
            onRecorded={(done) => {
              const left = gates.filter((g) => !done.includes(g.gate.gate_id));
              if (left.length === 0) {
                markRecorded();
                router.replace(nextHref, { scroll: false });
                return;
              }
              if (done.includes(current.gate.gate_id)) setCurrentId(left[0].gate.gate_id);
              router.refresh();
            }}
          />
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
