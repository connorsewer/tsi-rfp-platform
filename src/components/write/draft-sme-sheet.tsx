"use client";

import { useState } from "react";
import { AskExpertSheet, type AskPrefill } from "@/components/write/answer-acts";
import type { ReviewActionResult } from "@/app/rfps/[rfp_id]/review/actions";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ChevronDown } from "lucide-react";
import Link from "next/link";

type Act = (formData: FormData) => Promise<ReviewActionResult>;

/**
 * write-sme.md header act: a question not tied to a drafter's open question. The same
 * Ask an expert sheet Answers opens, with the question picked here. Nothing sends until approved.
 * One act, two things to ask about: a question, or a whole document, which opens Requirements'
 * Send to an expert picker over the RFP's files and headings.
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
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" size="sm">
            Ask an expert
            <ChevronDown aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setAsking({})}>A question</DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link href={`/rfps/${rfpId}/requirements?send=pick`}>A whole document</Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AskExpertSheet rfpId={rfpId} prefill={asking} onClose={() => setAsking(null)} domains={domains} askTo={askTo} fields={{}} requirements={requirements} action={draft} link={link} />
    </>
  );
}
