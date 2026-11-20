"use client";

import { Button } from "@/components/ui/button";
import Link from "@/components/ui/link";
import { useActs } from "@/components/write/answer-acts";

/**
 * P3: the focus card's dark button when the answer's next step is in its words (Fill the blank, Read again). It opens
 * the same editor as E and Edit answer, in place; nothing is written until the person saves.
 */
export function FocusEditAct({ label }: { label: string }) {
  const { mode, setMode } = useActs();
  if (mode !== "idle") return null;
  return (
    <Button className="self-start pointer-coarse:self-stretch" onClick={() => setMode("edit")}>
      {label}
    </Button>
  );
}

/** P3: Skip moves the focus card on and keeps the row where it is. It is not a record. 44 px to a touch (Design MUST 4). */
export function SkipLink({ href }: { href: string }) {
  return (
    <Link href={href} scroll={false} className="rounded-xs text-meta text-secondary-text underline-offset-2 hover:underline focus-visible:focus-ring pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center pointer-coarse:justify-center">
      Skip
    </Link>
  );
}
