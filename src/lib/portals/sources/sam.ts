import type { RfxType } from "@/lib/domain/enums";
import { PORTAL_FETCH_INIT, type PortalNotice, type PortalSource } from "../types";

/**
 * D-143. SAM.gov contract opportunities, through its public Get Opportunities API (v2). Federal
 * work for every line: Treasury's default resolution agents, IRS private collection, VA and DHA
 * third-party collections, federal contact centers, and VetVantage's veteran set-asides.
 *
 * It needs a free API key (SAM_API_KEY) from a SAM.gov account's settings. A key from an account
 * with a role in TSI's entity registration allows 1,000 calls a day; one without allows 10. A run
 * reads every notice posted since the last run, 1,000 a page, and keeps the ones the saved
 * searches match, so a day costs a few calls whatever the tier.
 */

const API = "https://api.sam.gov/opportunities/v2/search";
const PAGE = 1000;
const MAX_PAGES = 8;

/** Notice types that invite a response. Awards, justifications and special notices don't. */
const KEEP_TYPES = new Set(["solicitation", "combined synopsis/solicitation", "presolicitation", "sources sought"]);

interface SamOpportunity {
  noticeId: string;
  title?: string | null;
  solicitationNumber?: string | null;
  fullParentPathName?: string | null;
  postedDate?: string | null;
  type?: string | null;
  typeOfSetAside?: string | null;
  typeOfSetAsideDescription?: string | null;
  responseDeadLine?: string | null;
  naicsCode?: string | null;
  naicsCodes?: string[] | null;
  classificationCode?: string | null;
  active?: string | null;
  pointOfContact?: Array<{ fullName?: string | null; email?: string | null; type?: string | null }> | null;
  uiLink?: string | null;
  resourceLinks?: string[] | null;
}

const mdY = (d: Date) => `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}/${d.getUTCFullYear()}`;

const titleCase = (s: string) =>
  s
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/\b(Of|The|And|For|In|On)\b/g, (m) => m.toLowerCase())
    .replace(/^./, (m) => m.toUpperCase())
    .replace(/\(([a-z0-9]+)\)/gi, (m) => m.toUpperCase());

/** "VETERANS AFFAIRS, DEPARTMENT OF.VETERANS AFFAIRS, DEPARTMENT OF.244-NETWORK CONTRACT OFFICE 4" -> the department and the office. Pure. */
export function samBuyer(path: string | null | undefined): { buyer: string; office: string | null } {
  const parts = (path ?? "").split(".").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return { buyer: "A federal agency", office: null };
  const name = (p: string) => {
    const m = /^(.*),\s*department of( the)?$/i.exec(p);
    return titleCase(m ? `Department of${m[2] ?? ""} ${m[1]}` : p);
  };
  const office = parts.length > 1 ? titleCase(parts[parts.length - 1]!) : null;
  return { buyer: name(parts[0]!), office };
}

function rfxType(type: string): RfxType | null {
  return /sources sought/i.test(type) ? "sources_sought" : null;
}

/** One API row as a notice. Pure. */
export function samNotice(o: SamOpportunity): PortalNotice {
  const { buyer, office } = samBuyer(o.fullParentPathName);
  const contact = o.pointOfContact?.find((c) => c.type === "primary") ?? o.pointOfContact?.[0] ?? null;
  const naics = [...new Set([o.naicsCode, ...(o.naicsCodes ?? [])].filter((x): x is string => !!x))];
  return {
    source: "sam",
    notice_id: o.noticeId,
    solicitation_number: o.solicitationNumber?.trim() || null,
    title: (o.title ?? "").trim() || "Untitled notice",
    description: "",
    buyer,
    office,
    contact: contact ? { name: contact.fullName ?? null, email: contact.email ?? null } : null,
    posted: o.postedDate ?? "",
    due: o.responseDeadLine ?? null,
    notice_type: o.type ?? null,
    rfx_type: rfxType(o.type ?? ""),
    codes: { naics, ...(o.classificationCode ? { psc: [o.classificationCode] } : {}) },
    set_aside: o.typeOfSetAside?.trim() || null,
    set_aside_label: o.typeOfSetAsideDescription?.trim() || null,
    url: o.uiLink ?? `https://sam.gov/opp/${o.noticeId}/view`,
    documents: o.resourceLinks ?? [],
    country: "US",
  };
}

export function samSource(fetcher: typeof fetch = fetch): PortalSource {
  return {
    id: "sam",
    name: "SAM.gov",
    home: "https://sam.gov/search/?index=opp",
    missing: () => (process.env.SAM_API_KEY ? null : "Needs SAM_API_KEY"),
    async read(since, now) {
      const key = process.env.SAM_API_KEY;
      if (!key) throw new Error("SAM.gov needs an API key in SAM_API_KEY.");
      const out: PortalNotice[] = [];
      for (let page = 0; page < MAX_PAGES; page++) {
        const url = `${API}?${new URLSearchParams({ api_key: key, postedFrom: mdY(since), postedTo: mdY(now), limit: String(PAGE), offset: String(page * PAGE) })}`;
        const res = await fetcher(url, PORTAL_FETCH_INIT(60_000));
        if (!res.ok) throw new Error(`SAM.gov answered ${res.status}${res.status === 429 ? " (the key's daily limit is spent)" : res.status === 403 || res.status === 401 ? " (check SAM_API_KEY)" : ""}.`);
        const body = (await res.json()) as { totalRecords?: number; opportunitiesData?: SamOpportunity[] };
        const rows = body.opportunitiesData ?? [];
        for (const o of rows) if (KEEP_TYPES.has((o.type ?? "").toLowerCase()) && o.active !== "No") out.push(samNotice(o));
        if (rows.length < PAGE || (body.totalRecords ?? 0) <= (page + 1) * PAGE) break;
      }
      return out.filter((n) => !n.posted || n.posted >= since.toISOString().slice(0, 10)).sort((a, b) => a.posted.localeCompare(b.posted));
    },
  };
}
