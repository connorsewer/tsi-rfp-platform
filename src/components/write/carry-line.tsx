"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { LINK_INLINE } from "@/components/tsi/text-link";
import type { CarryLine as Line } from "@/lib/library/carry";
import { cn } from "@/lib/utils";

type Keep = (input: { candidate_id: string; as: "dismiss"; note?: string }) => Promise<{ ok: boolean; message: string }>;

const KEPT_NOTE = "Kept for this RFP only.";
const TITLE_MAX = 70;

/**
 * D-226. One line under an approved answer saying what the library does with it: these words
 * become an entry's next version (when the package goes out, or now), they become a new entry when
 * none answers the question (step 4), they did, or a person kept them for this RFP only. "Keep for
 * this RFP only" stops the library taking them.
 */
export function CarryLine({ line, keep, canWrite }: { line: Line; keep: Keep; canWrite: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  if (line.state === "kept") return <p className="mt-1 text-table text-pretty text-muted-foreground">Kept for this RFP only. The library doesn&apos;t take these words.</p>;
  const onKeep = () =>
    start(async () => {
      const r = await keep({ candidate_id: line.candidate_id, as: "dismiss", note: KEPT_NOTE });
      if (r.ok) toast("Kept for this RFP only.");
      else toast.error(r.message);
      router.refresh();
    });
  const keepButton = canWrite && (
    <Button variant="link" size="xs" className={cn(LINK_INLINE, "h-auto px-0 text-[length:inherit] font-normal")} pending={pending} onClick={onKeep}>
      Keep for this RFP only
    </Button>
  );
  const clientLine = line.state !== "took" && line.client ? ` The lines naming ${line.client} stay on the RFP.` : "";
  // D-226 step 4. No entry answers this question yet: the words become a new one, approved on a condition.
  if (line.state === "will_add")
    return (
      <p className="mt-1 mb-1.5 text-table text-pretty text-muted-foreground">
        {line.when === "package_out" ? "When the package goes out, the library adds these words as a new entry." : "The library adds these words as a new entry."} It&apos;s approved on the condition: {line.condition}
        {clientLine}{" "}
        {keepButton}
      </p>
    );
  const title = line.title.replace(/[.\s]+$/, "");
  // A question can run to several lines; the link names it in one, with the whole of it on hover.
  const entry = (
    <Link href={`/content/${line.content_item_id}`} title={title} className={LINK_INLINE}>
      {title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX).replace(/\s+\S*$/, "")}…` : title}
    </Link>
  );
  if (line.state === "took")
    return (
      <p className="mt-1 text-table text-pretty text-muted-foreground">
        {line.version === 1 ? <>These words became {entry}, {line.archived ? "a library entry that is now archived" : "a new library entry"}.</> : <>Version {line.version} of {entry} came from this answer.</>}{line.changed && " The entry has changed since."}
      </p>
    );
  return (
    <p className="mt-1 mb-1.5 text-table text-pretty text-muted-foreground">
      {line.when === "package_out" ? "When the package goes out, the library takes these words as " : "The library takes these words as "}version {line.version} of {entry}.{clientLine}{" "}
      {keepButton}
    </p>
  );
}
