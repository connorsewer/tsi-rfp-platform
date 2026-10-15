"use client";

import { OutsideWords } from "@/components/tsi/outside-words";
import { Bot } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { decideRequestAction } from "@/app/settings/agents/actions";
import { TextLink } from "@/components/tsi/text-link";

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
  /** An act the agent put on a card for the person (D-189): the card's own sentence, and whether it can be pressed now. */
  act?: { title: string; undo: string; lasting: string | null; pressable: boolean; stale: string | null; page: string | null };
}

/**
 * D-079. "Your agent asks": one request an agent filed for something only a person may do.
 * Answers are approved from the card, each as the person; an act the agent put on a card is pressed
 * from it, as the person (D-189); everything else opens its page.
 * The agent's own words are shown as a quote, never as the app's.
 */
export function AgentRequestCard({ r, actionsOnly = false }: { r: AgentRequestView; actionsOnly?: boolean }) {
  const [pending, start] = useTransition();
  // The decision pressed, so its button alone shows the Spinner.
  const [deciding, setDeciding] = useState<"approve" | "press" | "done" | "decline" | null>(null);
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
      ) : r.act?.pressable ? (
        // Named by its act, as the card in Ask is: pressing runs it as the person, charged to their week.
        <Button size="sm" disabled={pending && !on("press")} pending={on("press")} onClick={() => act("press")} className="h-auto min-h-7 py-1 text-left whitespace-normal">
          {r.kind_label}
        </Button>
      ) : (
        <Button size="sm" variant="secondary" disabled={pending && !on("done")} pending={on("done")} onClick={() => act("done")}>
          Mark done
        </Button>
      )}
      <TextLink href={r.href} className="inline-flex h-7 items-center rounded-sm px-2.5 text-table">
        {r.kind === "approve_answers" ? "Review first" : r.act?.page ? `Open ${r.act.page}` : "Open"}
      </TextLink>
      <Button size="sm" variant="ghost" disabled={pending && !on("decline")} pending={on("decline")} onClick={() => act("decline")}>
        Decline
      </Button>
    </div>
  );
  if (actionsOnly) return actions;
  return (
    // One request, a row in the Settings group that lists them (the group is the card).
    <div className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0">
      <div className="flex items-start gap-2.5">
        <Bot aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-meta text-muted-foreground">
            {agentWords(r.agent_name)} asks{r.rfp_name && ` · ${r.rfp_name}`}
          </p>
          {/* The title is the app's words; what the agent wrote is marked as its own. */}
          <h3 className="text-table font-semibold text-pretty">
            {r.kind === "approve_answers" ? `Approve ${r.objects} ${r.objects === 1 ? "answer" : "answers"}` : (r.act?.title ?? r.kind_label)}
          </h3>
          {r.act?.lasting && <p className="text-table text-pretty text-muted-foreground">Can&apos;t be undone. {r.act.lasting}</p>}
          {/* A confirm act asked for by name, checked again now: why it no longer applies; Mark done and Decline still close it. */}
          {r.act?.stale && <p className="text-table text-pretty text-muted-foreground">{r.act.stale}</p>}
          {/* An act's sentence is the app's own preview; only the agent's reason is its words (D-189). */}
          {r.act ? (
            r.rationale && (
              <OutsideWords from={`the agent's`} className="mt-1">
                {r.rationale}
              </OutsideWords>
            )
          ) : (
            <OutsideWords from={`the agent's`} className="mt-1">
              {r.summary}
              {r.rationale && `\n\n${r.rationale}`}
            </OutsideWords>
          )}
        </div>
      </div>
      {actions}
    </div>
  );
}

/** "bid-assistant" reads "The bid assistant agent": a person never reads the key's id. */
function agentWords(name: string): string {
  const words = name.replace(/[-_.]+/g, " ").trim();
  // A name that already reads as one ("Joanna's Claude", "Intake agent") stands alone; a key's handle gets "The … agent".
  return /['\u2019]/.test(words) || /\bagent$/i.test(words) ? words : `The ${words} agent`;
}
