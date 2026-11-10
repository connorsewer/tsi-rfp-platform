/**
 * D-206 identity hues: they name what kind of thing something is and never judge it
 * (DESIGN.md Colors). Who owns which hue, so one hue never means two things in one view:
 * requirement kinds own violet, cyan and slate; a line of business or entity takes teal, then
 * orchid, then slate; a place keeps its tile hue; an avatar hashes the person across all five.
 * Today's tile is the one blue tile: Today is the person's now (DESIGN.md, blue's job).
 */
import { ENTITY } from "@/lib/domain/enums";
import type { ActKind } from "@/lib/today/acts";
import type { NavPlace } from "@/lib/shell/nav";

export const IDENTITY_HUES = ["violet", "teal", "orchid", "cyan", "slate"] as const;
export type IdentityHue = (typeof IDENTITY_HUES)[number];
/** A tile's hue: an identity hue, or blue for Today. */
export type TileHue = IdentityHue | "blue";

export const PLACE_HUE: Record<NavPlace["icon"], TileHue> = {
  today: "blue",
  rfps: "slate",
  intake: "teal",
  library: "orchid",
  people: "cyan",
  insights: "violet",
  settings: "slate",
  help: "slate",
};

/** Kinds of work on Today: intake teal, decisions violet, people and assignments cyan, library orchid, files and checks slate. */
const KIND_GROUPS: Record<Exclude<IdentityHue, "slate">, readonly ActKind[]> = {
  teal: ["classify_intake", "routed_intake", "crm_match", "crm_create"],
  violet: ["decide_gates", "record_decision", "approve_plan", "recheck_override", "approve_dispatch", "sign_off_final_qa", "authorize_submission"],
  cyan: ["assign_owner", "assign_writers", "assign_tier", "draft_assigned", "comment_for_you", "directory_gaps", "waiting_sme", "waiting_buyer", "sign_in_locked", "feedback_answered", "remind_expert", "remind_department", "waiting_department"],
  orchid: ["library_review", "recheck_library", "source_changed", "expert_verdicts", "renew_documents", "check_freshness"],
};
const KIND_HUE = new Map<ActKind, IdentityHue>(Object.entries(KIND_GROUPS).flatMap(([hue, kinds]) => kinds.map((k) => [k, hue as IdentityHue] as const)));

export function actHue(kind: ActKind): IdentityHue {
  return KIND_HUE.get(kind) ?? "slate";
}

/** A requirement's kind on the table and on the file's highlights alike. */
export function requirementKindHue(kind: string | null | undefined): IdentityHue {
  if (kind === "question") return "violet";
  if (kind === "instruction") return "cyan";
  return "slate";
}

/** Lines of business and entities take teal then orchid, in a fixed order so a value keeps its hue everywhere; any past those two is slate. */
const LOB_HUES: readonly IdentityHue[] = ["teal", "orchid"];
export function lobHue(value: string, order: readonly string[]): IdentityHue {
  const i = order.indexOf(value);
  return i >= 0 && i < LOB_HUES.length ? LOB_HUES[i]! : "slate";
}

/** The sister companies in their fixed order: TSI's own carry no tag, so the first two take teal and orchid. */
const SISTER_ENTITIES = ENTITY.filter((e) => e !== "TSI");
/** A line of business or entity's hue, the same on an RFP's header and a library entry's tag. */
export const entityHue = (value: string): IdentityHue => lobHue(value, SISTER_ENTITIES);

/** An avatar's hue: a stable hash of the person's id (or name, where no id travels) across all five. */
export function avatarHue(key: string): IdentityHue {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
  return IDENTITY_HUES[Math.abs(h) % IDENTITY_HUES.length]!;
}

/** Tailwind classes per hue, written out whole so the scanner finds them. */
export const HUE_CLASS: Record<TileHue, { tile: string; text: string; dot: string }> = {
  violet: { tile: "bg-id-violet-bg text-id-violet", text: "text-id-violet", dot: "bg-id-violet-dot" },
  teal: { tile: "bg-id-teal-bg text-id-teal", text: "text-id-teal", dot: "bg-id-teal-dot" },
  orchid: { tile: "bg-id-orchid-bg text-id-orchid", text: "text-id-orchid", dot: "bg-id-orchid-dot" },
  cyan: { tile: "bg-id-cyan-bg text-id-cyan", text: "text-id-cyan", dot: "bg-id-cyan-dot" },
  slate: { tile: "bg-id-slate-bg text-id-slate", text: "text-id-slate", dot: "bg-id-slate-dot" },
  blue: { tile: "bg-blue-soft text-blue-text", text: "text-blue-text", dot: "bg-activity" },
};
