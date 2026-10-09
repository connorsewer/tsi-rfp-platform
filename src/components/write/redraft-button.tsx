"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { clearEvidenceCache } from "@/components/evidence/evidence-panel";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/tsi/tip";

type Result = { ok: boolean; message: string };

/**
 * A new draft for an answer that already has one: the sent-back, stale-source and changed-source
 * notes all say "redraft it". It writes the next version from the current library; every earlier
 * version stays. It costs a model call, so the first press asks and the second runs.
 */
export function RedraftButton({ rfpId, requirementId, cost, run }: { rfpId: string; requirementId: string; cost: string | null; run: (rfp_id: string, requirement_id?: string) => Promise<Result> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    if (!asking) return;
    const t = setTimeout(() => setAsking(false), 4000);
    return () => clearTimeout(t);
  }, [asking]);

  const press = () => {
    if (!asking) return setAsking(true);
    setAsking(false);
    start(async () => {
      const r = await run(rfpId, requirementId);
      if (r.ok) toast(r.message);
      else toast.error(r.message);
      clearEvidenceCache();
      // The new draft is the latest version: drop a pinned ?version=.
      const url = new URL(window.location.href);
      if (url.searchParams.has("version")) {
        url.searchParams.delete("version");
        router.replace(`${url.pathname}?${url.searchParams}`, { scroll: false });
      } else router.refresh();
    });
  };

  return (
    <Tip text={"Draft a new version from the current library. This version stays."}><Button
      variant="link"
      size="xs"
      onClick={press}
      onBlur={() => setAsking(false)}
      pending={pending}
      className="h-auto px-0 text-[length:inherit] font-normal"
    >
      {asking && !pending ? (cost ? `Redraft for ${cost}?` : "Redraft now?") : "Redraft"}
    </Button></Tip>
  );
}
