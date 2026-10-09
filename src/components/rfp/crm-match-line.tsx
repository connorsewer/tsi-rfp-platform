"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/tsi/form-error";

/**
 * Audit A5-06. crm_match (D-148) asked on the RFP itself, not only in Today: a line under the
 * header while a CRM record that may be this RFP waits for a person to say. The same act and
 * outcome as Today's form.
 */
export function CrmMatchLine({
  rfpId,
  recordId,
  crm,
  canAnswer,
  decide,
}: {
  rfpId: string;
  recordId: string;
  /** "SGI collections · Saskatchewan Government Insurance · due Oct 30". */
  crm: string;
  canAnswer: boolean;
  decide: (formData: FormData) => Promise<{ ok: boolean; message: string }>;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const answer = (choice: "same" | "different") =>
    start(async () => {
      setError(null);
      const fd = new FormData();
      fd.set("rfp_id", rfpId);
      fd.set("zoho_record_id", recordId);
      fd.set("choice", choice);
      const r = await decide(fd);
      if (!r.ok) {
        setError(r.message);
        return;
      }
      toast(choice === "same" ? "Tied to the CRM record" : "Kept apart");
      router.refresh();
    });
  return (
    <div id="crm-match" role="region" aria-label="Same RFP?" className="flex scroll-mt-4 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface-subtle px-4 py-2 text-table @xl:px-rfp">
      <p className="min-w-0 flex-1 text-pretty">
        <span className="font-semibold">Same RFP?</span> <span className="text-muted-foreground">The CRM has a record that may be this one: {crm}.</span>
      </p>
      {canAnswer && (
        <span className="flex shrink-0 items-center gap-2">
          <Button size="sm" variant="outline" disabled={pending} onClick={() => answer("same")}>
            Same RFP
          </Button>
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => answer("different")}>
            Different RFPs
          </Button>
        </span>
      )}
      {error && (
        <FormError className="basis-full">
          {error}
        </FormError>
      )}
    </div>
  );
}
