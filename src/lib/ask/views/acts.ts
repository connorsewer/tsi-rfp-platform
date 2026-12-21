import type { Principal } from "@/lib/actions/principal";
import { signInOn } from "@/lib/shell/actor";
import { openActs, type Act, type ActKind } from "@/lib/today/acts";
import { teamViewer, viewerOf, type Viewer } from "@/lib/today/viewer";
import { outside, type UntrustedSource } from "../untrusted";
import type { ViewContext } from "../view";

/** Whose acts these are, as the shell reads them for a page (`myViewer`): the team queue while sign-in is off. */
export const actsViewer = (p: Principal): Viewer => (signInOn() ? viewerOf({ person_id: p.person_id, actor_id: p.actor_id, role: p.role }) : teamViewer());

/**
 * This person's open acts, read once a turn: The RFP, RFPs and Today each start from them, and
 * reading them walks every open RFP. Callers filter or copy the list; none changes it.
 */
export function turnActs({ db, principal, memo }: Pick<ViewContext, "db" | "principal" | "memo">, now = new Date()): readonly Act[] {
  const viewer = actsViewer(principal);
  return memo(`open_acts:${JSON.stringify(viewer)}`, () => openActs(db, viewer, now));
}

/**
 * The acts whose line or reason carries words from outside TSI: a section's heading, a file's
 * name, an expert question's subject (drafted from the buyer's question, so it can quote it), an
 * intake item's subject, or an agent's ask. Every other act is the app's own words and counts.
 */
const WORDS_FROM: Partial<Record<ActKind, UntrustedSource>> = {
  review_section: "buyer_file",
  section_returned: "buyer_file",
  addendum_review: "buyer_file",
  approve_dispatch: "buyer_file",
  waiting_sme: "buyer_file",
  routed_intake: "intake_email",
  agent_request: "agent_request",
};

/** An act's line and why it's there, marked when they carry outside words. */
export function actWords(act: Pick<Act, "kind" | "title" | "evidenceSummary">) {
  const from = WORDS_FROM[act.kind];
  return from ? { title: outside(from, act.title), why: outside(from, act.evidenceSummary) } : { title: act.title, why: act.evidenceSummary };
}
