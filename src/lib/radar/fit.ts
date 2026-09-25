import { label } from "@/components/rfp/labels";
import type { Entity, LineOfBusiness, RfxType } from "@/lib/domain/enums";
import { RFX_TYPE_ZOHO } from "@/lib/domain/enums";
import { lossThemes, type LossTheme } from "@/lib/outcomes/lessons";
import { LOSS_THEME_WORDS } from "@/lib/outcomes/loss-themes";
import { tally, type CountedBid } from "@/lib/outcomes/outcomes";
import { similarity } from "@/lib/outcomes/similar";

/**
 * Opportunity radar, the fit read (docs/design/opportunity-radar.md). Pure: no db, no model.
 * Given TSI's past bids, it says how bids like this one went (same client, then the closest
 * group of peers with enough history), what the losses were most often on, and how much of a
 * questionnaire like this the library already backed. history.ts loads the inputs.
 *
 * One definition with the decision package's similar bids (D-108, D-109): the past bids are
 * `countedBids` (reconciled wins and losses only), "like this" is `similarity` in
 * outcomes/similar.ts, and the peer groups below only narrow that pool, never widen it.
 *
 * Thresholds are module constants, not policy.ts values: they shape what the line says, they
 * don't decide anything, and policy.ts is a shared contract (AGENTS.md).
 */

/** A peer group is named once it holds this many decided bids; below it, the group with the most history wins. */
export const MIN_PEER_BIDS = 3;
/** Losses needed before the line names what they were most often on. */
export const MIN_LOSSES_FOR_THEME = 2;
/** Questions needed across past questionnaires before a library share is shown. */
export const MIN_COVERAGE_QUESTIONS = 10;

/** One past bid with a counted outcome (outcomes.ts `countedBids`), as much of it as the fit read uses. */
export type PastBid = Pick<CountedBid, "rfp_id" | "rfp_name" | "issuer_name" | "entity" | "line_of_business" | "rfx_type" | "sector" | "final_outcome" | "reason" | "what_to_change">;

/** One past questionnaire that went out: how many questions, and how many drew on a library answer still in use. */
export interface PastQuestionnaire {
  rfp_id: string;
  line_of_business: LineOfBusiness;
  rfx_type: RfxType | null;
  questions: number;
  covered: number;
}

export interface FitHistory {
  bids: PastBid[];
  questionnaires: PastQuestionnaire[];
}

/** What is known about the opportunity being triaged. Every field may be missing on an unread intake item. */
export interface Opportunity {
  /** Left out of its own history. */
  rfp_id?: string | null;
  issuer_name: string | null;
  entity: Entity | null;
  line_of_business: LineOfBusiness | null;
  rfx_type: RfxType | null;
  sector?: string | null;
}

export type PeerBasis = "line_and_sector" | "line_and_type" | "line";
export type CoverageBasis = "line_and_type" | "line";

export interface FitTally {
  /** Who the group is, in words: "Unity Health", "ARM RFPs", "ARM bids". */
  label: string;
  won: number;
  lost: number;
}

export interface FitRead {
  client: FitTally | null;
  peers: (FitTally & { basis: PeerBasis }) | null;
  /** What the losses in the client and peer groups were most often on; two themes when tied. */
  topLoss: { themes: LossTheme[]; count: number; losses: number } | null;
  coverage: { share: number; questions: number; rfps: number; basis: CoverageBasis; label: string } | null;
}

const norm = (s: string | null | undefined) =>
  (s ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/^the /, "")
    .trim();

/** "RFPs", "RFQs", "sources sought notices"; null for Other, which says nothing about the work. */
function typeNoun(t: RfxType | null): string | null {
  if (!t || t === "other") return null;
  if (t === "sources_sought") return "sources sought notices";
  return `${RFX_TYPE_ZOHO[t]}s`;
}

interface Group<B> {
  basis: B;
  label: string;
  match: (x: { line_of_business: LineOfBusiness; rfx_type: RfxType | null; sector?: string | null }) => boolean;
}

/** Peer groups inside the line of business, most specific first. A group needs the fields it reads. */
function peerGroups(o: Opportunity): Group<PeerBasis>[] {
  const lob = o.line_of_business && o.line_of_business !== "OTHER" ? o.line_of_business : null;
  if (!lob) return [];
  const noun = typeNoun(o.rfx_type);
  const sector = norm(o.sector);
  const groups: Group<PeerBasis>[] = [];
  if (sector) groups.push({ basis: "line_and_sector", label: `${label(lob)} bids in ${o.sector!.trim()}`, match: (b) => b.line_of_business === lob && norm(b.sector) === sector });
  if (noun) groups.push({ basis: "line_and_type", label: `${label(lob)} ${noun}`, match: (b) => b.line_of_business === lob && b.rfx_type === o.rfx_type });
  groups.push({ basis: "line", label: `${label(lob)} bids`, match: (b) => b.line_of_business === lob });
  return groups;
}

/** The first group with enough history; failing that, the one with the most (the more specific on a tie). */
function pick<T, B>(groups: Group<B>[], rows: T[], match: (g: Group<B>, row: T) => boolean, size: (rows: T[]) => number, min: number) {
  const sized = groups.map((g) => ({ g, rows: rows.filter((r) => match(g, r)) })).filter((x) => x.rows.length > 0);
  return sized.find((x) => size(x.rows) >= min) ?? sized.reduce<(typeof sized)[number] | null>((best, x) => (!best || size(x.rows) > size(best.rows) ? x : best), null);
}

/**
 * The fit read for one opportunity. `jev` is Jev's stored read of each loss's text (D-040), when
 * the caller has one; without it the ticked themes and the keyword rules stand (D-033, D-043).
 */
export function readFit(history: FitHistory, o: Opportunity, jev?: Map<string, LossTheme[]>): FitRead {
  // The pool is what the similar-bids list would count: same buyer or same line (an intake item has no questions to share yet).
  const me = { issuer_name: o.issuer_name ?? "", line_of_business: o.line_of_business ?? "", entity: o.entity, rfx_type: o.rfx_type };
  const like = history.bids.filter((b) => b.rfp_id !== o.rfp_id).map((b) => ({ b, s: similarity(me, b, 0) })).filter((x) => x.s.similar);

  const clientBids = like.filter((x) => x.s.same_buyer).map((x) => x.b);
  const client = clientBids.length ? { label: clientBids[0]!.issuer_name.trim(), ...tally(clientBids) } : null;

  const bids = like.map((x) => x.b);
  const peerPick = pick(peerGroups(o), bids, (g, b) => g.match(b), (r) => r.length, MIN_PEER_BIDS);
  const peers = peerPick ? { basis: peerPick.g.basis, label: peerPick.g.label, ...tally(peerPick.rows) } : null;

  const losses = [...new Map([...clientBids, ...(peerPick?.rows ?? [])].filter((b) => b.final_outcome === "lost").map((b) => [b.rfp_id, b])).values()];
  let topLoss: FitRead["topLoss"] = null;
  if (losses.length >= MIN_LOSSES_FOR_THEME) {
    const themes = lossThemes({ lines: losses }, jev).filter((t) => t.theme !== "other");
    const top = themes[0];
    if (top && top.count >= MIN_LOSSES_FOR_THEME) topLoss = { themes: themes.filter((t) => t.count === top.count).slice(0, 2).map((t) => t.theme), count: top.count, losses: losses.length };
  }

  const covGroups = peerGroups(o).filter((g): g is Group<CoverageBasis> => g.basis === "line_and_type" || g.basis === "line");
  const qs = history.questionnaires.filter((q) => q.rfp_id !== o.rfp_id && q.questions > 0);
  const questions = (rows: PastQuestionnaire[]) => rows.reduce((n, q) => n + q.questions, 0);
  const covPick = pick(covGroups, qs, (g, q) => g.match(q), questions, MIN_COVERAGE_QUESTIONS);
  const covQuestions = covPick ? questions(covPick.rows) : 0;
  const coverage =
    covPick && covQuestions >= MIN_COVERAGE_QUESTIONS
      ? { share: covPick.rows.reduce((n, q) => n + q.covered, 0) / covQuestions, questions: covQuestions, rfps: covPick.rows.length, basis: covPick.g.basis, label: covPick.g.label }
      : null;

  return { client, peers, topLoss, coverage };
}

const counts = (t: FitTally) => `${t.won} won, ${t.lost} lost`;

export interface FitText {
  /** For a table cell: the peer (or client) count. */
  short: string;
  /** One sentence for the triage form. */
  full: string;
}

/** The fit read in words, or null when there is nothing to say (the line stays off the screen). */
export function fitText(f: FitRead): FitText | null {
  const parts: string[] = [];
  if (f.client) parts.push(`${f.client.label} ${counts(f.client)}`);
  if (f.peers) parts.push(`${f.peers.label} ${counts(f.peers)}`);
  if (f.topLoss) {
    const on = f.topLoss.themes.map((t) => LOSS_THEME_WORDS[t]).join(" and ");
    const { count, losses } = f.topLoss;
    parts[parts.length - 1] += count < losses ? `, losses most often on ${on} (${count} of ${losses})` : `, ${losses === 2 ? "both" : `all ${losses}`} losses on ${on}`;
  }
  if (f.coverage) {
    const pct = Math.round(f.coverage.share * 100);
    parts.push(`library answers backed ${pct}% of ${f.coverage.questions} questions on past ${f.coverage.label}`);
  }
  if (!parts.length) return null;
  const shortOf = f.peers ?? f.client;
  const short = shortOf ? `${shortOf.label} ${counts(shortOf)}` : `Library backed ${Math.round(f.coverage!.share * 100)}%`;
  const full = parts.join(" · ");
  return { short, full: full.charAt(0).toUpperCase() + full.slice(1) };
}
