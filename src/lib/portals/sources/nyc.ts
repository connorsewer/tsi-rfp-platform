import type { RfxType } from "@/lib/domain/enums";
import { plainText } from "../csv";
import { OPEN_LOOK_BACK_DAYS, PORTAL_FETCH_INIT, type PortalNotice, type PortalSource } from "../types";

/**
 * D-143. The City Record, New York City's official notices, through NYC Open Data (Socrata, no
 * key). City agencies post every solicitation there: Finance's tax and parking collections, 311,
 * and Health + Hospitals notices are among TSI's past bids. The open data is reloaded every week or
 * so, so each read takes every solicitation still open that was posted in the last
 * OPEN_LOOK_BACK_DAYS, and the watch drops the ones already in Intake.
 */

const API = "https://data.cityofnewyork.us/resource/dg92-zbpx.json";

interface CityRecordRow {
  request_id: string;
  start_date?: string;
  agency_name?: string;
  short_title?: string;
  type_of_notice_description?: string;
  selection_method_description?: string;
  category_description?: string;
  pin?: string;
  due_date?: string;
  contact_name?: string;
  email?: string;
  additional_description_1?: string;
}

function rfxType(method: string): RfxType | null {
  if (/proposal/i.test(method)) return "rfp";
  if (/sealed bid/i.test(method)) return "ifb";
  if (/information|expression of interest/i.test(method)) return "rfi";
  return null;
}

/** One City Record row as a notice. Pure. */
export function cityRecordNotice(r: CityRecordRow): PortalNotice {
  return {
    source: "nyc_city_record",
    notice_id: r.request_id,
    solicitation_number: r.pin?.trim() || null,
    title: plainText(r.short_title ?? "") || "Untitled notice",
    description: plainText(r.additional_description_1 ?? ""),
    buyer: !r.agency_name ? "New York City" : /^(nyc|new york city)\b/i.test(r.agency_name.trim()) ? r.agency_name.trim() : `New York City ${r.agency_name.trim()}`,
    office: null,
    contact: r.contact_name || r.email ? { name: r.contact_name ?? null, email: r.email ?? null } : null,
    posted: (r.start_date ?? "").slice(0, 10),
    due: r.due_date ?? null,
    notice_type: r.selection_method_description ?? r.type_of_notice_description ?? null,
    rfx_type: rfxType(r.selection_method_description ?? ""),
    codes: {},
    set_aside: null,
    set_aside_label: null,
    url: `https://a856-cityrecord.nyc.gov/RequestDetail/${r.request_id}`,
    documents: [],
    country: "US",
  };
}

export function cityRecordSource(fetcher: typeof fetch = fetch): PortalSource {
  return {
    id: "nyc_city_record",
    name: "NYC City Record",
    home: "https://a856-cityrecord.nyc.gov/",
    missing: () => null,
    async read(_since, now) {
      const day = (d: Date) => d.toISOString().slice(0, 10);
      const where = `start_date >= '${day(new Date(now.getTime() - OPEN_LOOK_BACK_DAYS * 86_400_000))}T00:00:00' AND due_date >= '${day(now)}T00:00:00' AND section_name = 'Procurement' AND type_of_notice_description = 'Solicitation'`;
      const url = `${API}?${new URLSearchParams({ $where: where, $limit: "2000", $order: "start_date ASC" })}`;
      const res = await fetcher(url, PORTAL_FETCH_INIT(60_000));
      if (!res.ok) throw new Error(`NYC Open Data answered ${res.status}.`);
      return ((await res.json()) as CityRecordRow[]).filter((r) => r.request_id).map(cityRecordNotice);
    },
  };
}
