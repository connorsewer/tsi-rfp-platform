"use client";

import { ListChecks } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/**
 * Intake's primary act (X-14): open the oldest item still waiting on a person. With nothing
 * waiting the button stays and the press says so, instead of vanishing.
 */
export function DecideOldest({ oldestId }: { oldestId: string | null }) {
  if (!oldestId)
    return (
      <Button type="button" onClick={() => toast("Nothing is waiting on a person.")}>
        <ListChecks aria-hidden />
        Decide the oldest
      </Button>
    );
  return (
    <Button render={<Link href={`/intake/${oldestId}`} />} nativeButton={false}>
      <ListChecks aria-hidden />
      Decide the oldest
    </Button>
  );
}
