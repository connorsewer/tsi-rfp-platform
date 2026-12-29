"use client";

import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { useTransition, useState } from "react";
import { toast } from "sonner";
import { clearEvidenceCache } from "@/components/evidence/evidence-panel";
import { Button } from "@/components/ui/button";
import { LINK_INLINE } from "@/components/tsi/text-link";
import { Tip } from "@/components/tsi/tip";
import { cn } from "@/lib/utils";

type Result = { ok: boolean; message: string };

export interface SameQuestionLineProps {
  rfpId: string;
  requirementId: string;
  /** The linked questions, each with its label and a link to it on this page. */
  others: Array<{ id: string; label: string; href: string }>;
  /** The label of the question this one copies from, when it isn't the first. */
  from: string | null;
  /** Offer "Use its answer": the first question has an answer this one doesn't say. */
  canUse: boolean;
  /** This answer was written apart from the first, and they say different things. */
  drift: boolean;
  /** This answer copied the first, and the first has moved on since. */
  behind: boolean;
  /** The version open on the page, so a copy never lands on top of someone's newer save. */
  open?: number;
  copy: (input: { rfp_id: string; requirement_id: string; open?: number }) => Promise<Result>;
  unlink: (input: { rfp_id: string; requirement_id: string }) => Promise<Result>;
}

const list = (xs: string[]) => (xs.length === 1 ? xs[0] : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/**
 * D-124. One line under a question the RFP asks again in other words: which one, whether the
 * two answers have drifted apart, and the two acts. "Use its answer" writes this question's next
 * version from the first one's answer; "Not the same" unlinks them for good.
 */
export function SameQuestionLine({ rfpId, requirementId, others, from, canUse, drift, behind, open, copy, unlink }: SameQuestionLineProps) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<"use" | "unlink" | null>(null);
  const act = (which: "use" | "unlink") => {
    setBusy(which);
    start(async () => {
      const r = which === "use" ? await copy({ rfp_id: rfpId, requirement_id: requirementId, open }) : await unlink({ rfp_id: rfpId, requirement_id: requirementId });
      if (r.ok) toast(r.message);
      else toast.error(r.message);
      clearEvidenceCache();
      const url = new URL(window.location.href);
      if (which === "use" && url.searchParams.has("version")) {
        url.searchParams.delete("version");
        router.replace(`${url.pathname}?${url.searchParams}`, { scroll: false });
      } else if (!r.ok) router.refresh();
    });
  };

  const links = others.map((o, i) => (
    <span key={o.id}>
      {i > 0 && (i === others.length - 1 ? " and " : ", ")}
      <Link href={o.href} scroll={false} className="font-semibold text-foreground underline-offset-2 hover:underline focus-visible:focus-ring">
        {o.label}
      </Link>
    </span>
  ));
  const said = from
    ? behind
      ? `${from}'s answer changed after this one copied it.`
      : drift
        ? `The two answers say different things. Read them side by side before either goes out.`
        : null
    : drift
      ? `The answers say different things. Read them side by side before either goes out.`
      : null;

  return (
    <p className={`mt-1 text-table text-pretty ${drift || behind ? "text-gov-unverified" : "text-muted-foreground"}`}>
      {from ? "The same question as " : "Asked again in other words as "}
      {links}.
      {said ? ` ${said}` : ""}{" "}
      <span className="inline-flex gap-3">
        {canUse && (
          <Button variant="link" size="xs" className={cn(LINK_INLINE, "h-auto px-0 text-[length:inherit] font-normal")} pending={pending && busy === "use"} disabled={pending && busy !== "use"} onClick={() => act("use")}>
            {behind ? "Use its new answer" : "Use its answer"}
          </Button>
        )}
        <Tip text={`Unlink this question from ${list(others.map((o) => o.label))}. Each keeps its own answer.`}><Button
          variant="link"
          size="xs"
          className={cn(LINK_INLINE, "h-auto px-0 text-[length:inherit] font-normal")}
          pending={pending && busy === "unlink"}
          disabled={pending && busy !== "unlink"}
          onClick={() => act("unlink")}
        >
          Not the same
        </Button></Tip>
      </span>
    </p>
  );
}
