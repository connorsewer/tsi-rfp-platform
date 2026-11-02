"use client";

import { Check, Copy } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

type Result = { ok: boolean; message: string };
type Label = "miss" | "fine" | null;

/**
 * What a super admin does with one flagged answer: call it a real miss or fine (or put it back),
 * and for a real miss copy the command that turns the turn into an eval case. The command carries
 * the turn's id so the id never has to be shown.
 */
export function FlagReview({ turn_id, label, decide }: { turn_id: string; label: Label; decide: (fd: FormData) => Promise<Result> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [chosen, setChosen] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const pick = (value: "miss" | "fine" | "open") => {
    if (pending) return;
    setChosen(value);
    const fd = new FormData();
    fd.set("turn_id", turn_id);
    fd.set("label", value);
    start(async () => {
      const r = await decide(fd);
      if (!r.ok) toast.error(r.message);
      setChosen(null);
      router.refresh();
    });
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`npx tsx scripts/ask-case-from-turn.ts ${turn_id}`);
    } catch {
      toast.error("Could not copy. Run the script with this turn's id instead.");
      return;
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {label === null ? (
        <>
          <Button type="button" size="sm" pending={pending && chosen === "miss"} onClick={() => pick("miss")}>
            Real miss
          </Button>
          <Button type="button" size="sm" variant="secondary" pending={pending && chosen === "fine"} onClick={() => pick("fine")}>
            Fine
          </Button>
        </>
      ) : (
        <Button type="button" size="sm" variant="ghost" pending={pending && chosen === "open"} onClick={() => pick("open")}>
          Look at it again
        </Button>
      )}
      {label === "miss" && (
        <Button type="button" size="sm" variant="secondary" onClick={() => void copy()} aria-live="polite">
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? "Copied" : "Copy the test command"}
        </Button>
      )}
    </div>
  );
}
