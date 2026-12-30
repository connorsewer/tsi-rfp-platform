"use client";

import { Button } from "@/components/ui/button";
import Link from "@/components/ui/link";
import { useActs } from "@/components/write/answer-acts";
import { useNextAnswer } from "@/components/write/next-answer";

/** Opens the same editor as E and Edit answer, in place. */
export function FocusEditAct({ label }: { label: string }) {
  const { mode, setMode } = useActs();
  if (mode !== "idle") return null;
  return (
    <Button className="self-start pointer-coarse:self-stretch" onClick={() => setMode("edit")}>
      {label}
    </Button>
  );
}

export function SkipLink({ requirementId }: { requirementId: string }) {
  const href = useNextAnswer()?.(requirementId);
  if (!href) return null;
  return (
    <Link href={href} scroll={false} className="rounded-xs text-meta text-secondary-text underline-offset-2 hover:underline focus-visible:focus-ring pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center pointer-coarse:justify-center">
      Skip
    </Link>
  );
}
