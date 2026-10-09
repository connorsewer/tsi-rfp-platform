"use client";

import { OutsideWords } from "@/components/tsi/outside-words";
import { Bot } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { decideRequestAction } from "@/app/settings/agents/actions";

export interface AgentRequestView {
  request_id: string;
  agent_name: string;
  kind: string;
  kind_label: string;
  summary: string;
  rationale: string | null;
  objects: number;
  rfp_name: string | null;
  href: string;
  created_at: string;
}

/**
 * D-079. "Your agent asks": one request an agent filed for something only a person may do.
 * Answers are approved from the card, each as the person; everything else opens its page.
 * The agent's own words are shown as a quote, never as the app's.
 */
export function AgentRequestCard({ r, actionsOnly = false }: { r: AgentRequestView; actionsOnly?: boolean }) {
  const [pending, start] = useTransition();
  // The decision pressed, so its button alone shows the Spinner.
  const [deciding, setDeciding] = useState<"approve" | "done" | "decline" | null>(null);
  const on = (d: NonNullable<typeof deciding>) => pending && deciding === d;
  const act = (decision: NonNullable<typeof deciding>) => {
    setDeciding(decision);
    start(async () => {
      const res = await decideRequestAction({ request_id: r.request_id, decision });
      if (res.ok) toast.success(res.message);
      else toast.error(res.message);
    });
  };
  const actions = (
    <div className={actionsOnly ? "flex flex-wrap items-center gap-2" : "flex flex-wrap items-center gap-2 pl-6.5"}>
      {r.kind === "approve_answers" ? (
        <Button size="sm" disabled={pending && !on("approve")} pending={on("approve")} onClick={() => act("approve")}>
          Approve {r.objects} {r.objects === 1 ? "answer" : "answers"}
        </Button>
      ) : (
        <Button size="sm" variant="secondary" disabled={pending && !on("done")} pending={on("done")} onClick={() => act("done")}>
          Mark done
        </Button>
      )}
      <Link href={r.href} className="inline-flex h-7 items-center rounded-sm px-2.5 text-table text-link hover:underline outline-none focus-visible:focus-ring">
        {r.kind === "approve_answers" ? "Review first" : "Open"}
      </Link>
      <Button size="sm" variant="ghost" disabled={pending && !on("decline")} pending={on("decline")} onClick={() => act("decline")}>
        Decline
      </Button>
    </div>
  );
  if (actionsOnly) return actions;
  return (
    <article className="flex flex-col gap-2 rounded-md border border-border bg-surface p-4">
      <div className="flex items-start gap-2.5">
        <Bot aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-meta text-muted-foreground">
            {agentWords(r.agent_name)} asks{r.rfp_name && ` · ${r.rfp_name}`}
          </p>
          {/* The title is the app's words; what the agent wrote is marked as its own (design audit S1-06). */}
          <h3 className="text-table font-semibold text-pretty">
            {r.kind === "approve_answers" ? `Approve ${r.objects} ${r.objects === 1 ? "answer" : "answers"}` : r.kind_label}
          </h3>
          <OutsideWords from={`the agent's`} className="mt-1">
            {r.summary}
            {r.rationale && `\n\n${r.rationale}`}
          </OutsideWords>
        </div>
      </div>
      {actions}
    </article>
  );
}

/** "bid-assistant" reads "The bid assistant agent": a person never reads the key's id (design audit S2-07). */
function agentWords(name: string): string {
  return `The ${name.replace(/[-_.]+/g, " ").trim()} agent`;
}
