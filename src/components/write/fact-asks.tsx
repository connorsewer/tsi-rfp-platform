"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { decideFactRequestAct, removeFactValueAct } from "@/app/rfps/[rfp_id]/drafting/registry/actions";
import { Button } from "@/components/ui/button";
import { useCanWrite } from "@/components/shell/who-can";
import type { FactRequestRow, FactValueRow } from "@/lib/facts/fact-home";

/**
 * Writer view W2. What answer edits asked of the registry: a new value waiting on whoever keeps
 * the fact, and the values one RFP or line of business reads in place of the registry's.
 */
export function FactAsks({ requests: all, values, canAdd = false }: { requests: FactRequestRow[]; values: FactValueRow[]; /** Anyone who edits, who adds a proposed fact (D-194 3e, D-536). */ canAdd?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  // A viewer reads the asks; deciding them is a writer's.
  const canWrite = useCanWrite();
  // D-513: questions from sent bids have their own view (Show › Questions from sent bids).
  const requests = all.filter((r) => !r.proposed && !r.question);
  const proposed = all.filter((r) => r.proposed);
  if (!requests.length && !proposed.length && !values.length) return null;
  const run = (key: string, act: () => Promise<{ ok: boolean; message: string }>) => {
    setBusy(key);
    start(async () => {
      const r = await act();
      if (r.ok) {
        toast(r.message);
        router.refresh();
      } else toast.error(r.message);
      setBusy(null);
    });
  };
  const on = (key: string) => pending && busy === key;
  return (
    <div className="flex max-w-[76ch] flex-col gap-3 pt-1">
      {requests.length > 0 && (
        <section aria-label="Asked to update" className="flex flex-col gap-1.5">
          <p className="text-table font-semibold">Asked to update</p>
          <ul className="flex flex-col gap-2">
            {requests.map((r) => (
              <li key={r.request_id} className="flex flex-col gap-1">
                <span className="text-table text-pretty">
                  {r.label}: {r.value_text} → {r.asked} <span className="text-muted-foreground">· {r.requested_by}{r.reason ? `, ${r.reason.charAt(0).toLowerCase()}${r.reason.slice(1)}` : ""}</span>
                </span>
                {canWrite && <div className="flex flex-wrap items-center gap-2">
                  {!r.kb && (
                    <Button size="sm" variant="outline" disabled={pending && !on(`${r.request_id}:apply`)} pending={on(`${r.request_id}:apply`)} onClick={() => run(`${r.request_id}:apply`, () => decideFactRequestAct(r.request_id, "apply"))}>
                      Change to {r.asked}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" disabled={pending && !on(`${r.request_id}:dismiss`)} pending={on(`${r.request_id}:dismiss`)} onClick={() => run(`${r.request_id}:dismiss`, () => decideFactRequestAct(r.request_id, "dismiss"))}>
                    {r.kb ? "Close the request" : "Keep the value"}
                  </Button>
                  {r.kb && <span className="text-meta text-muted-foreground">This fact comes from the registry file, so the new value goes in there; close the request once it has.</span>}
                </div>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {proposed.length > 0 && (
        <section aria-label="Proposed facts" className="flex flex-col gap-1.5">
          <p className="text-table font-semibold">Proposed facts</p>
          <ul className="flex flex-col gap-2">
            {proposed.map((r) => (
              <li key={r.request_id} className="flex flex-col gap-1">
                <span className="text-table text-pretty">
                  {sentence(r.asked)}{" "}
                  <span className="text-muted-foreground">
                    {r.proposed!.held_by}. Proposed by {r.requested_by}
                    {r.proposed!.said_by ? `, who heard it from ${sentence(r.proposed!.said_by)}` : "."}
                  </span>
                </span>
                {r.reason && <span className="text-meta text-muted-foreground text-pretty">{r.reason.split(". ")[0]}</span>}
                {canAdd && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="outline" disabled={pending && !on(`${r.request_id}:apply`)} pending={on(`${r.request_id}:apply`)} onClick={() => run(`${r.request_id}:apply`, () => decideFactRequestAct(r.request_id, "apply"))}>
                      Add to the registry
                    </Button>
                    <Button size="sm" variant="ghost" disabled={pending && !on(`${r.request_id}:dismiss`)} pending={on(`${r.request_id}:dismiss`)} onClick={() => run(`${r.request_id}:dismiss`, () => decideFactRequestAct(r.request_id, "dismiss"))}>
                      Do not add it
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {values.length > 0 && (
        <section aria-label="Values for one RFP or line of business" className="flex flex-col gap-1.5">
          <p className="text-table font-semibold">Values for one RFP or line of business</p>
          <ul className="flex flex-col gap-1">
            {values.map((v) => {
              const key = `${v.fact_id}:${v.scope}:${v.scope_id}`;
              return (
                <li key={key} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-table">
                  <span className="text-pretty">
                    {v.label}: {v.value_text} <span className="text-muted-foreground">for {v.where} · registry says {v.registry} · {v.set_by}</span>
                  </span>
                  {canWrite && (
                    <Button size="sm" variant="ghost" disabled={pending && !on(key)} pending={on(key)} onClick={() => run(key, () => removeFactValueAct(v.fact_id, v.scope, v.scope_id))}>
                      Use the registry&apos;s
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Ends a person's words with one full stop, whether or not they typed it. */
const sentence = (words: string) => `${words.trim().replace(/[.\s]+$/, "")}.`;
