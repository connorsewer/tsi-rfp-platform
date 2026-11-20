"use client";

import type { ChosenTo } from "@/lib/review/sme";
import { useState } from "react";
import { AskExpertSheet, type AskPrefill } from "@/components/write/answer-acts";
import type { ReviewActionResult } from "@/app/rfps/[rfp_id]/review/actions";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ChevronDown } from "lucide-react";
import Link from "@/components/ui/link";

type Act = (formData: FormData) => Promise<ReviewActionResult>;

/**
 * write-sme.md header act: a question not tied to a drafter's open question. The same
 * Ask an expert sheet Answers opens, with the question picked here. Nothing sends until approved.
 * One act, two ways in: ask a question, or send a document, which opens Requirements'
 * Send to an expert picker over the RFP's files and headings.
 */
export function DraftSmeSheet({
  rfpId,
  requirements,
  domains,
  askTo,
  chosenTo,
  draft,
  link,
}: {
  rfpId: string;
  requirements: Array<{ id: string; label: string; main?: boolean }>;
  domains: string[];
  askTo?: Record<string, string>;
  chosenTo?: ChosenTo;
  draft: Act;
  link: Act;
}) {
  const [asking, setAsking] = useState<AskPrefill | null>(null);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" />}>
          Ask an expert
          <ChevronDown aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max">
          <DropdownMenuItem onClick={() => setAsking({})}>Ask a question</DropdownMenuItem>
          <DropdownMenuItem render={<Link href={`/rfps/${rfpId}/requirements?send=pick`} />}>Send a document…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AskExpertSheet rfpId={rfpId} prefill={asking} onClose={() => setAsking(null)} domains={domains} askTo={askTo} chosenTo={chosenTo} fields={{}} requirements={requirements} action={draft} link={link} />
    </>
  );
}
