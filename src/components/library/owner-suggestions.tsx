"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { SuggestedOwnerGroup } from "@/lib/library/owner-suggest";
import { fmt } from "./labels";

type Accept = (person_id: string) => Promise<{ ok: boolean; message: string }>;

function Row({ g, accept }: { g: SuggestedOwnerGroup; accept: Accept }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-t border-border py-3 first:border-t-0">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-table font-semibold">
          {g.name}
          {g.department && <span className="font-normal text-muted-foreground">, {g.department}</span>}
        </p>
        <p className="text-meta text-pretty text-muted-foreground">
          {g.subjects.slice(0, 3).join("; ")}
          {g.subjects.length > 3 ? ` and ${g.subjects.length - 3} more` : ""}
          {g.backups.length ? ` · backup ${g.backups.join(", ")}` : " · no backup on the map"}
        </p>
        <p className="line-clamp-1 text-meta text-tertiary">For example: {g.examples[0]}</p>
      </div>
      <div className="flex items-center gap-2">
        {pending && <LoaderCircle aria-hidden className="size-3.5 animate-spin text-muted-foreground" />}
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await accept(g.person_id);
              if (r.ok) toast(r.message);
              else toast.error(r.message);
              router.refresh();
            })
          }
        >
          Assign {fmt(g.count)}
        </Button>
      </div>
    </li>
  );
}

/** D-042: one row per SME, each accepting all of that person's suggested entries at once. */
export function OwnerSuggestionList({ groups, accept }: { groups: SuggestedOwnerGroup[]; accept: Accept }) {
  return (
    <ul className="rounded-md border border-border bg-surface px-4">
      {groups.map((g) => (
        <Row key={g.person_id} g={g} accept={accept} />
      ))}
    </ul>
  );
}
