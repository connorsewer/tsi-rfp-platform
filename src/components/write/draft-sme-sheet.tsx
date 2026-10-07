"use client";

import { useState } from "react";
import { AskExpertSheet, type AskPrefill } from "@/components/write/answer-acts";
import type { ReviewActionResult } from "@/app/rfps/[rfp_id]/review/actions";
import { Button } from "@/components/ui/button";

type Act = (formData: FormData) => Promise<ReviewActionResult>;

/**
 * write-sme.md header act: a question not tied to a drafter's open question. Audit A5-10: the same
 * Ask an expert sheet Answers opens, with the question picked here. Nothing sends until approved.
 */
export function DraftSmeSheet({
  rfpId,
  requirements,
  domains,
  askTo,
  draft,
  link,
}: {
  rfpId: string;
  requirements: Array<{ id: string; label: string }>;
  domains: string[];
  askTo?: Record<string, string>;
  draft: Act;
  link: Act;
}) {
  const [asking, setAsking] = useState<AskPrefill | null>(null);
  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setAsking({})}>
        Ask an expert
      </Button>
      <AskExpertSheet rfpId={rfpId} prefill={asking} onClose={() => setAsking(null)} domains={domains} askTo={askTo} fields={{}} requirements={requirements} action={draft} link={link} />
    </>
  );
}
