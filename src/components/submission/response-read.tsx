"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";
import { toast } from "sonner";
import { Spinner } from "@/components/ui/spinner";
import { count } from "@/lib/format/count";
import type { FindingKind, ResponseRead } from "@/lib/export/response-read";
import { FormError } from "@/components/tsi/form-error";

const KIND: Record<FindingKind, string> = {
  conflict: "Answers disagree",
  other_client: "Another client",
  wrong_entity: "Wrong TSI company",
  repeat: "Repeated paragraph",
};

const LINK = "rounded-xs text-link underline-offset-2 hover:underline focus-visible:focus-ring disabled:opacity-60";

/**
 * D-119. The whole-response read on the final QA step: what an evaluator would notice across
 * answers. Advisory: nothing here blocks the sign-off, and each finding links to its questions.
 */
export function ResponseReadPanel({ rfpId, read, when, readAgain }: { rfpId: string; read: ResponseRead; when: string | null; readAgain: (rfp_id: string) => Promise<{ ok: boolean; message: string }> }) {
  const router = useRouter();
  const [pending, start] = useTransition();

  // While the read runs, read the page again now and then so the result appears.
  useEffect(() => {
    if (!read.reading) return;
    const t = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(t);
  }, [read.reading, router]);

  const again = (label: string) => (
    <button
      type="button"
      className={LINK}
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await readAgain(rfpId);
          if (!r.ok) toast.error(r.message);
          router.refresh();
        })
      }
    >
      {label}
    </button>
  );

  const status = read.reading ? (
    <span role="status" className="inline-flex items-center gap-1.5 text-activity">
      <Spinner className="size-3.5" /> Reading all {count(read.answers, "answer")}
    </span>
  ) : read.failed ? (
    <>
      <FormError inline quiet>{read.failed}</FormError> {again("Read again")}
    </>
  ) : read.read ? (
    <>
      <span>
        Read {when}
        {read.read.stale ? ". Answers changed since." : ""}
      </span>{" "}
      {again("Read again")}
    </>
  ) : (
    again("Read the whole response")
  );

  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3">
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-meta text-muted-foreground">
        <span className="font-semibold text-foreground">Across the response</span>
        {status}
      </p>
      {read.findings.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {read.findings.map((f, i) => (
            <li key={i} className="flex flex-col gap-1 text-table">
              <p className="text-pretty">
                <span className="text-muted-foreground">{KIND[f.kind]}: </span>
                {f.summary}
              </p>
              <p className="flex flex-wrap gap-x-2 text-meta">
                {f.questions.map((q) => (
                  <Link key={q.requirement_id} href={`/rfps/${rfpId}/drafting?requirement=${q.requirement_id}`} className={LINK}>
                    {q.label}
                  </Link>
                ))}
              </p>
              {f.quotes.map((quote, j) => (
                <p key={j} className="border-l-2 border-border pl-2 text-meta text-pretty text-muted-foreground">
                  {quote}
                </p>
              ))}
            </li>
          ))}
        </ul>
      ) : (
        read.read &&
        !read.reading && <p className="text-meta text-muted-foreground">Nothing found across {count(read.answers, "answer")}: no conflicting figures, other clients or repeated paragraphs.</p>
      )}
    </div>
  );
}
