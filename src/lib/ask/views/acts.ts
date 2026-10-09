import type { Principal } from "@/lib/actions/principal";
import { signInOn, TEAM_QUEUE } from "@/lib/shell/actor";
import type { Act, ActKind, Viewer } from "@/lib/today/acts";
import { outside, type UntrustedSource } from "../untrusted";

/** Whose acts these are, as the shell reads them for a page (`myViewer`): the team queue while sign-in is off. */
export const actsViewer = (p: Principal): string | Viewer => (signInOn() ? { ids: [p.person_id, p.actor_id], keeper: p.role === "super_admin", role: p.role } : TEAM_QUEUE);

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
