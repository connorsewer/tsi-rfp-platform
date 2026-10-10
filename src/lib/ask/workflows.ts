import type { Principal } from "@/lib/actions/principal";
import { PLAYBOOKS, type AskWorkflow, type Playbook } from "@/lib/agent/playbooks";
import { mayAct } from "./flag";

/**
 * WO-ask step 2 (S2d-4). The playbooks a person can run from Ask's "/" menu (D-103), each with the
 * words it sends (`ask` in playbooks.ts). A workflow is offered by who the person is and the page
 * they're on, read on the server: one that changes anything only to someone Ask may act for, and
 * one about "this RFP" only on an RFP's pages. Choosing one sends its words as the person's own
 * message, with `context.workflow` naming it, so the model reads nothing a person couldn't have
 * typed. Someone who types the same words sends a plain message, and Ask's acts refuse as they
 * would any other.
 */

export interface Workflow {
  slash: AskWorkflow["slash"];
  label: string;
  says: string;
  playbook: Playbook;
}

/** An RFP's own pages, where "this RFP" is the one open. */
const onRfp = (pathname: string) => /^\/rfps\/[^/]+(\/|$)/.test(pathname);

/** The workflows this person may run on this page, in the order the work happens. */
export function workflowsFor(principal: Pick<Principal, "role">, pathname: string): Workflow[] {
  const acts = mayAct(principal);
  return PLAYBOOKS.flatMap(({ playbook, ask }) =>
    !ask || (ask.acts && !acts) || (ask.where === "rfp" && !onRfp(pathname)) ? [] : [{ slash: ask.slash, label: ask.label, says: ask.says, playbook }],
  );
}

/** A workflow by its slash, whoever runs it and wherever: its name and its words. Null for one that isn't. */
export function workflowOf(slash: string): AskWorkflow | null {
  return PLAYBOOKS.find((p) => p.ask?.slash === slash)?.ask ?? null;
}

/**
 * Whether a message is the workflow's words. The composer trims its draft before it sends, and a
 * line break may arrive as \r\n; beyond those the words match exactly, case and all, so a message
 * that says anything else is never taken for the workflow.
 */
export const isWorkflowWords = (message: string, w: Pick<Workflow, "says">): boolean => message.replace(/\r\n/g, "\n").trim() === w.says;
