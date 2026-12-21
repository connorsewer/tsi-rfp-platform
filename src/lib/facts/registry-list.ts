import type { FactUse, Proof, RegistryViewRow } from "@/lib/governance/registry";
import type { CertificationShown, CompanyCertificationShown } from "./certification-text";
import type { FactLinkCount } from "@/lib/library/fact-links";
import { NEEDS_SOURCE } from "./source";
import { noNextCheck } from "./next-check";
import type { Stewardship } from "./stewardship";
import { cycleDays, cycleValue } from "./terms";

/**
 * The facts registry as a list: what a row holds, and the filters and sort the page and its CSV share (D-534), so
 * the file holds exactly the rows the page shows for the same URL. Client-safe: no database here.
 */

/**
 * `library`: D-085, the library answers that state the fact, and how many of them disagree; `disagreeing` names
 * those answers so the count opens them. `steward`: D-101, who keeps it true.
 */
export type RegistryRow = RegistryViewRow & { proof: Proof; used: FactUse[]; library?: FactLinkCount; disagreeing?: Array<{ id: string; title: string }>; steward: Stewardship;
  /** D-553: set on a certification fact, TSI's U.S. position. */
  certification?: CertificationShown;
  /** D-602: a certification fact only another company's set has (TSI Canada); it is listed in that set, not among other facts. */
  certification_elsewhere?: true;
  certification_list?: true;
  /** D-602: on a row of a company's own set, that company and its position. */
  set?: { company: string; name: string; position: CompanyCertificationShown };
};

/** The owner filter's value for a fact nobody keeps. */
export const NO_OWNER = "none";

export const FACT_SORTS = ["fact", "next", "checked", "owner"] as const;
export type FactSort = (typeof FACT_SORTS)[number];
export const FACT_SORT_LABELS: Record<FactSort, string> = { fact: "Fact", next: "Next check", checked: "Last checked", owner: "Expert" };

export interface FactListParams {
  proof?: string | null;
  check?: string | null;
  owner?: string | null;
  cycle?: string | null;
  q?: string | null;
  sort?: string | null;
}

export const isFactSort = (v: string | null | undefined): v is FactSort => !!v && (FACT_SORTS as readonly string[]).includes(v);

/** The rows a filter keeps. A replaced registry row has no keeper of its own, so the owner and cycle filters leave it out. */
export function filterFacts<R extends RegistryRow>(rows: R[], p: FactListParams): R[] {
  const q = (p.q ?? "").toLowerCase().trim();
  const cycle = p.cycle ? cycleDays(p.cycle) : undefined;
  return rows.filter(
    (r) =>
      // D-579: "Needs a source" is its own test, not a proof kind: a Verified fact may still need one.
      (!p.proof || (p.proof === NEEDS_SOURCE ? r.no_source : r.proof.kind === p.proof)) &&
      (!p.check || r.steward.state === p.check) &&
      (!p.owner || (!r.superseded_by && (p.owner === NO_OWNER ? !r.steward.owner : r.steward.owner?.person_id === p.owner))) &&
      (cycle === undefined || (!r.superseded_by && r.steward.review_every_days === cycle)) &&
      (!q || r.label.toLowerCase().includes(q) || r.value_text.toLowerCase().includes(q)),
  );
}

const time = (iso: string | null) => (iso ? Date.parse(iso) : null);

/**
 * The order a sort asks for; "fact" keeps the registry's own order (overlays first, then by name). A date sort puts
 * the soonest first and a fact never checked before every dated one, since it is the first to look at. Ties keep the
 * registry's order.
 */
export function sortFacts<R extends RegistryRow>(rows: R[], sort: FactSort | null | undefined): R[] {
  if (!sort || sort === "fact") return rows;
  const at = new Map(rows.map((r, i) => [r.fact_id, i] as const));
  const key = (r: R): [number, number | string] => {
    // A replaced row sorts last: the row that replaced it carries the keeping.
    if (r.superseded_by) return [2, 0];
    if (sort === "owner") return r.steward.owner ? [0, r.steward.owner.name.toLowerCase()] : [1, 0];
    // D-576: a fact on Never that was checked has no next check, so it goes after every dated one.
    if (sort === "next" && noNextCheck(r.steward)) return [1, 0];
    const t = time(sort === "next" ? r.steward.due_at : r.steward.checked_at);
    return t === null ? [0, -Infinity] : [0, t];
  };
  return [...rows].sort((a, b) => {
    const [ga, ka] = key(a);
    const [gb, kb] = key(b);
    if (ga !== gb) return ga - gb;
    if (ka !== kb) return typeof ka === "string" ? ka.localeCompare(kb as string) : (ka as number) - (kb as number);
    return at.get(a.fact_id)! - at.get(b.fact_id)!;
  });
}

/** The owners the owner filter offers: everyone who keeps a fact, by name, then "No owner" when some fact has none. */
export function ownerOptions(rows: RegistryRow[]): Array<{ id: string; name: string }> {
  const live = rows.filter((r) => !r.superseded_by);
  const named = new Map(live.flatMap((r) => (r.steward.owner ? [[r.steward.owner.person_id, r.steward.owner.name] as const] : [])));
  const list = [...named].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  return live.some((r) => !r.steward.owner) ? [...list, { id: NO_OWNER, name: "Not set" }] : list;
}

/** The cycles in use, shortest first and Never last (D-576), as the cycle filter's values. */
export const cycleOptions = (rows: RegistryRow[]): string[] =>
  [...new Set(rows.filter((r) => !r.superseded_by).map((r) => r.steward.review_every_days))].sort((a, b) => (a ?? Infinity) - (b ?? Infinity)).map(cycleValue);

/** D-553: the certification facts first, each part in the order it came in. */
export function certificationsFirst<R extends RegistryRow>(rows: R[]): R[] {
  return [...rows.filter((r) => r.certification), ...rows.filter((r) => !r.certification)];
}
