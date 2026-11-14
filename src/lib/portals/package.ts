import { label } from "@/lib/rfp/labels";
import type { Entity } from "@/lib/domain/enums";
import { monthDay } from "@/lib/format/date";
import { isPast } from "@/lib/rfp/dates";
import { daysLeft, endOfDayIn, TSI_ZONE } from "@/lib/time/zone";
import { fitText, readFit, type FitHistory } from "@/lib/radar/fit";
import { entityForLine } from "@/lib/rfp/entity";
import type { PortalMatch, PortalNotice, PortalPackage } from "./types";

/**
 * D-143. The package a watched notice carries into Intake: why it came in, why it may fit, and
 * what to check first. Written from the notice and the app's own history (the opportunity radar's
 * fit read, D-109), with no model call.
 */

const SOURCE_NAMES: Record<PortalNotice["source"], string> = { sam: "SAM.gov", canadabuys: "CanadaBuys", nyc_city_record: "NYC City Record", seao: "SEAO (Quebec)" };

/** SAM.gov set-asides a large business can't prime. */
const SMALL_ONLY = new Set(["SBA", "SBP", "8A", "8AN", "HZC", "HZS", "WOSB", "WOSBSS", "EDWOSB", "EDWOSBSS", "ISBEE", "IEE", "BICiv", "VSBCiv"]);
/** Veteran set-asides: work VetVantage bids for. */
const VETERAN = new Set(["SDVOSBC", "SDVOSBS", "VSA", "VSS"]);

const SHORT_WINDOW_DAYS = 10;

const quote = (xs: string[]) => xs.map((x) => (/^[A-Z]+ \d/.test(x) ? x : `“${x}”`));
/** A portal's bare day, or a floating midnight (NYC's Socrata due_date), means by the end of that day on TSI's clock. */
const dueMoment = (due: string): string => {
  const day = /^(\d{4}-\d{2}-\d{2})(?:[T ]00:00(?::00(?:\.0+)?)?)?$/.exec(due.trim())?.[1];
  return day ? endOfDayIn(day, TSI_ZONE) : due;
};

const list = (xs: string[]) => (xs.length <= 2 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

export function packageFor(n: PortalNotice, match: PortalMatch, history: FitHistory, now: Date): PortalPackage {
  const entity: Entity | null = n.country === "CA" ? "TSI_CANADA" : entityForLine(match.line_of_business);
  const fit = readFit(history, { issuer_name: n.buyer, entity, line_of_business: match.line_of_business, rfx_type: n.rfx_type });

  const line = label(match.line_of_business);
  const why = [`Matched the ${match.search} search${match.search === line ? "" : ` (${line})`} on ${list(quote(match.matched.slice(0, 4)))}.`];
  if (fit.client) why.push(`TSI has bid to ${fit.client.label} before: ${fit.client.won} won, ${fit.client.lost} lost.`);
  if (n.set_aside && VETERAN.has(n.set_aside)) why.push(`Set aside for ${n.set_aside_label ?? "veteran-owned businesses"}: a VetVantage bid.`);
  if (n.country === "CA") why.push("A Canadian public buyer: TSI Canada would bid.");

  const watch: string[] = [];
  if (n.due) {
    // Calendar days on TSI's clock (a notice has no zone of its own); past its moment, it was due, never a negative count.
    const due = dueMoment(n.due);
    const days = daysLeft(due, now, TSI_ZONE);
    if (days !== null && isPast(due, now, TSI_ZONE)) watch.push(`Responses were due ${monthDay(n.due)}.`);
    else if (days !== null && days <= SHORT_WINDOW_DAYS) watch.push(`Responses are due ${monthDay(n.due)}, ${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`}.`);
  } else watch.push("The portal gives no response date. Check the notice.");
  if (n.set_aside && SMALL_ONLY.has(n.set_aside)) watch.push(`Set aside for ${n.set_aside_label ?? "small businesses"}. TSI cannot bid as the prime, only as a subcontractor.`);
  if (n.rfx_type === "sources_sought" || n.rfx_type === "rfi") watch.push(`${n.rfx_type === "rfi" ? "A request for information" : "A sources sought notice"}: it asks what vendors can do, not for a priced proposal.`);
  if (/presolicitation/i.test(n.notice_type ?? "")) watch.push("A presolicitation: the solicitation itself comes later on the same notice.");
  if (n.source === "seao") watch.push("A Quebec tender, published in French: check the language the response must be in.");
  if (/petites entreprises|small business/i.test(n.notice_type ?? "")) watch.push(`Limited to small businesses (${n.notice_type}). TSI cannot bid as the prime.`);

  return {
    source: n.source,
    source_name: SOURCE_NAMES[n.source],
    notice_id: n.notice_id,
    url: n.url,
    solicitation_number: n.solicitation_number,
    buyer: n.buyer,
    posted: n.posted,
    due: n.due,
    notice_type: n.notice_type,
    set_aside: n.set_aside_label ?? n.set_aside,
    entity,
    match,
    why,
    watch,
    fit_at_import: fitText(fit)?.full ?? null,
    documents: n.documents.slice(0, 20),
  };
}

/** The intake item's notes: what the arrival read reads, and what the Source tab shows. */
export function noticeNotes(n: PortalNotice, p: PortalPackage): string {
  const codes = Object.entries(n.codes)
    .filter(([, v]) => v.length)
    .map(([k, v]) => `${k.toUpperCase()} ${v.join(", ")}`)
    .join("; ");
  const lines = [
    n.title,
    `Buyer: ${n.buyer}${n.office ? ` (${n.office})` : ""}`,
    `Posted on ${p.source_name} ${n.posted}.${n.due ? ` Responses due ${n.due}.` : ""}`,
    [n.solicitation_number && `Solicitation ${n.solicitation_number}.`, n.notice_type && `Notice type: ${n.notice_type}.`, n.set_aside_label && `Set-aside: ${n.set_aside_label}.`].filter(Boolean).join(" "),
    codes && `Codes: ${codes}`,
    n.contact && `Contact: ${[n.contact.name, n.contact.email].filter(Boolean).join(", ")}`,
    n.url && `Notice: ${n.url}`,
    n.documents.length ? `Documents:\n${n.documents.slice(0, 20).join("\n")}` : "",
    n.description && `\n${n.description.slice(0, 12_000)}`,
  ];
  return lines.filter(Boolean).join("\n");
}
