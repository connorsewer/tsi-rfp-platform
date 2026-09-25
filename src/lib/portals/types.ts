import type { Entity, LineOfBusiness, RfxType } from "@/lib/domain/enums";

/**
 * D-143. Watching public buyer portals. A source reads one portal's public notices; the matcher
 * keeps the ones that fit a line of business; the watch adds those to Intake with a package that
 * says why each came in. Nothing is pursued or answered automatically: a person decides in Intake.
 */

export type PortalSourceId = "sam" | "canadabuys" | "nyc_city_record" | "seao";

/** One notice as a portal published it, in the words it used. */
export interface PortalNotice {
  source: PortalSourceId;
  /** The portal's own id for the notice; with `source` it keys duplicates. */
  notice_id: string;
  /** The buyer's number for the solicitation, when the portal gives one. */
  solicitation_number: string | null;
  title: string;
  /** Plain text, HTML stripped. May be empty: SAM.gov lists titles only. */
  description: string;
  buyer: string;
  /** The office inside the buyer, when the portal names one ("Veterans Affairs, Department of › 244-Network Contract Office 4"). */
  office: string | null;
  contact: { name: string | null; email: string | null } | null;
  /** ISO day or datetime. */
  posted: string;
  /** ISO datetime, or null when the portal gives none. */
  due: string | null;
  /** The portal's notice type in its own words ("Solicitation", "Sources Sought", "Request for Proposal"). */
  notice_type: string | null;
  rfx_type: RfxType | null;
  /** Industry codes the portal tags it with, e.g. { naics: ["561440"] } or { unspsc: ["84141600"] }. */
  codes: Record<string, string[]>;
  /** SAM.gov's set-aside code, e.g. "SDVOSBC"; null when open to everyone. */
  set_aside: string | null;
  set_aside_label: string | null;
  url: string | null;
  /** Documents the portal links, for the person who downloads the package. Never fetched by the watch. */
  documents: string[];
  country: "US" | "CA";
}

export interface PortalSource {
  id: PortalSourceId;
  name: string;
  /** Where a person reads it. */
  home: string;
  /** Null when it can read now; otherwise what it's missing, in a sentence. */
  missing(): string | null;
  /**
   * Notices posted on or after `since`, oldest first. A portal whose open data lags (NYC's is
   * reloaded every week or so) returns every notice still open that was posted in the last
   * OPEN_LOOK_BACK_DAYS instead; the watch drops the ones already in Intake. Throws on a network
   * or format error.
   */
  read(since: Date, now: Date): Promise<PortalNotice[]>;
}

/** Why a notice was kept: the saved search it matched and the words or codes that matched. */
export interface PortalMatch {
  line_of_business: LineOfBusiness;
  search: string;
  /** Phrases and codes found, in the notice's words: "debt collection", "NAICS 561440". */
  matched: string[];
  /** Higher is surer; ranks notices when a run has more than it adds. */
  score: number;
}

/**
 * The package a watched notice carries into Intake (in the intake item's created event, rule 7).
 * `why` and `watch` are sentences written at import from the notice and the app's own history,
 * with no model call; the arrival read then runs on the item like any other.
 */
export interface PortalPackage {
  source: PortalSourceId;
  source_name: string;
  notice_id: string;
  url: string | null;
  solicitation_number: string | null;
  buyer: string;
  posted: string;
  due: string | null;
  notice_type: string | null;
  set_aside: string | null;
  entity: Entity | null;
  match: PortalMatch;
  /** Why it may fit: the search, TSI's history with the buyer and with bids like it. */
  why: string[];
  /** What to check before pursuing: a short window, a set-aside TSI can't prime, an RFI. */
  watch: string[];
  /** The fit line as it read when the notice came in (radar/fit.ts), for before the arrival read. */
  fit_at_import: string | null;
  documents: string[];
}

/** How far back a lagging portal's open notices are read. */
export const OPEN_LOOK_BACK_DAYS = 60;

/** Every portal read names itself: some portals refuse a bare "node" client. */
export const PORTAL_FETCH_INIT = (timeoutMs: number): RequestInit => ({ headers: { "user-agent": "TSI-RFX-portal-watch/1.0", accept: "*/*" }, signal: AbortSignal.timeout(timeoutMs) });
