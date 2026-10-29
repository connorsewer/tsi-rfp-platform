"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { TextLink } from "@/components/tsi/text-link";
import { Checkbox } from "@/components/ui/checkbox";

/**
 * D-298. Triage › Requirements: the one tick that puts a compliance matrix in the response, beside the
 * list it is built from. Off by default: most RFPs don't need one. On, it says where it prints and opens
 * the matrix, where the place can change.
 */
export function MatrixSwitchLine({
  rfpId,
  on,
  after,
  switchOn,
}: {
  rfpId: string;
  on: boolean;
  after: string | null;
  /** Left out for a viewer. */
  switchOn?: (rfp_id: string, on: boolean) => Promise<{ ok: boolean; message: string }>;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const flip = (v: boolean) =>
    start(async () => {
      const r = await switchOn!(rfpId, v);
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      router.refresh();
    });
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-table">
      <label className="inline-flex items-center gap-2 pointer-coarse:min-h-11">
        {switchOn ? <Checkbox checked={on} onCheckedChange={(v) => !pending && flip(v === true)} /> : null}
        <span className={on ? "font-semibold" : ""}>{switchOn ? "Include a compliance matrix in the response" : on ? "The response has a compliance matrix" : "No compliance matrix in the response"}</span>
      </label>
      <span className="text-muted-foreground">{on ? `· ${after ? `after ${after}` : "at the end"} ·` : "· most RFPs don't need one ·"}</span>
      <TextLink inline href={`/rfps/${rfpId}/drafting/matrix`}>{on ? "Open the matrix" : "See what it would show"}</TextLink>
    </div>
  );
}
