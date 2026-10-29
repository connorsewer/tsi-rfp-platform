"use client";

import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";
import { toast } from "sonner";
import { FormError } from "@/components/tsi/form-error";
import { LINK_INLINE, TextLink } from "@/components/tsi/text-link";
import { Spinner } from "@/components/ui/spinner";
import type { PlacementState } from "@/lib/export/compliance-suggest";
import { cn } from "@/lib/utils";

/**
 * D-208. Draft's line about the RFP's mandatory instructions: how many still have no place in the
 * response, with the one press that looks (the compliance matrix's own read, drafts included). The
 * places and the confirming stay on the matrix; this only says so while the draft is being written.
 */
export function InstructionCheck({ rfpId, state, check }: { rfpId: string; state: PlacementState; check: (rfp_id: string) => Promise<{ ok: boolean; message: string }> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  useEffect(() => {
    if (!state.running) return;
    const t = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(t);
  }, [state.running, router]);
  if (state.open === 0) return null;
  const press = (label: string) => (
    <button
      type="button"
      className={cn(LINK_INLINE, "disabled:opacity-60")}
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await check(rfpId);
          if (!r.ok) toast.error(r.message);
          router.refresh();
        })
      }
    >
      {label}
    </button>
  );
  const open = `${state.open} mandatory ${state.open === 1 ? "instruction" : "instructions"}`;
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-meta text-tertiary">
      {state.running ? (
        <span role="status" className="inline-flex items-center gap-1.5 text-activity">
          <Spinner className="size-3.5" /> Finding where each instruction is met
        </span>
      ) : state.failed ? (
        <>
          <FormError inline quiet>{state.failed}</FormError> {press("Try again")}
        </>
      ) : state.last_at ? (
        <>
          <span>
            {state.none.length
              ? `${state.none.length} of ${open} ${state.none.length === 1 ? "has" : "have"} no place in the response yet.`
              : `${state.open === 1 ? "The 1 mandatory instruction has" : `All ${state.open} mandatory instructions have`} a place found in the response${Object.values(state.suggested).some((p) => p.draft) ? ", some in drafts" : ""}. Nobody has confirmed ${state.open === 1 ? "it" : "them"} yet.`}
          </span>{" "}
          {press("Check again")} <TextLink href={`/rfps/${rfpId}/submission#s-matrix`}>Open the list of mandatory requirements</TextLink>
        </>
      ) : (
        <>
          <span>{open} to meet in the response.</span> {press("Check where each is met")}
        </>
      )}
    </p>
  );
}
