import type { RfxType } from "@/lib/domain/enums";
import { PORTAL_FETCH_INIT, type PortalNotice, type PortalSource } from "../types";

/**
 * D-146. SEAO, Quebec's public tender system, through its open data on Données Québec (Open
 * Contracting Data Standard, CC BY 4.0, no key). Quebec ministries, universities, school service
 * centres, Santé Québec and cities publish every tender there, in French: TSI Canada's
 * collections and contact-centre work in Quebec.
 *
 * SEAO publishes one file a week (Monday to Sunday, out the next morning). Each read takes the
 * weekly files of the last READ_WEEKS weeks and keeps the tenders still open; the watch drops the
 * ones already in Intake.
 */

export const SEAO_DATASET = "https://www.donneesquebec.ca/recherche/api/3/action/package_show?id=systeme-electronique-dappel-doffres-seao";
/** Four weeks: most Quebec tenders close within 30 days of publication. */
export const READ_WEEKS = 4;

interface SeaoRelease {
  ocid: string;
  date?: string;
  tag?: string[];
  buyer?: { name?: string };
  tender?: {
    id?: string;
    title?: string;
    status?: string;
    procurementMethodDetails?: string;
    tenderPeriod?: { startDate?: string; endDate?: string };
    items?: Array<{ description?: string; classification?: { id?: string; description?: string } }>;
    documents?: Array<{ url?: string }>;
  };
}

interface CkanResource {
  name?: string;
  url?: string;
}

function rfxType(method: string): RfxType | null {
  if (/demande de prix/i.test(method)) return "rfq";
  if (/int[ée]r[êe]t|qualification/i.test(method)) return "rfi";
  return null;
}

/** "hebdo_20260914_20260920.json" -> "2026-09-20", the last day the file covers. Pure. */
export function weekEnd(name: string): string | null {
  const m = /^hebdo_\d{8}_(\d{4})(\d{2})(\d{2})\.json$/.exec(name);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** The weekly files to read: those ending in the last READ_WEEKS weeks, oldest first. Pure. */
export function weeklyFiles(resources: CkanResource[], now: Date): Array<{ end: string; url: string }> {
  const from = new Date(now.getTime() - READ_WEEKS * 7 * 86_400_000).toISOString().slice(0, 10);
  return resources
    .map((r) => ({ end: weekEnd(r.name ?? ""), url: r.url ?? "" }))
    .filter((r): r is { end: string; url: string } => !!r.end && !!r.url && r.end >= from)
    .sort((a, b) => a.end.localeCompare(b.end));
}

/** One tender release as a notice. Pure. */
export function seaoNotice(r: SeaoRelease): PortalNotice {
  const t = r.tender ?? {};
  const classes = (t.items ?? []).map((i) => i.classification).filter((c): c is { id?: string; description?: string } => !!c);
  return {
    source: "seao",
    notice_id: r.ocid,
    solicitation_number: t.id?.trim() || null,
    title: (t.title ?? "").replace(/\s+/g, " ").trim() || "Avis sans titre",
    // SEAO gives no summary; the commodity names ("Services de recouvrement de dette") stand in for one.
    description: [...new Set([...classes.map((c) => c.description), ...(t.items ?? []).map((i) => i.description)].filter(Boolean))].join("\n"),
    buyer: (r.buyer?.name ?? "").replace(/[\s.]+$/, "").trim() || "A Quebec public body",
    office: null,
    contact: null,
    posted: (t.tenderPeriod?.startDate ?? r.date ?? "").slice(0, 10),
    due: t.tenderPeriod?.endDate ?? null,
    notice_type: t.procurementMethodDetails ?? null,
    rfx_type: rfxType(t.procurementMethodDetails ?? ""),
    codes: { unspsc: [...new Set(classes.map((c) => c.id).filter((x): x is string => !!x))] },
    set_aside: null,
    set_aside_label: null,
    url: t.documents?.find((d) => d.url)?.url ?? "https://seao.gouv.qc.ca/",
    documents: [],
    country: "CA",
  };
}

/** Tenders still open at `now` in one weekly file, the latest release of each. Pure. */
export function openTenders(releases: SeaoRelease[], now: Date): PortalNotice[] {
  const latest = new Map<string, SeaoRelease>();
  for (const r of releases) {
    if (!r.ocid || !r.tag?.some((x) => x === "tender" || x === "tenderUpdate")) continue;
    const seen = latest.get(r.ocid);
    if (!seen || (r.date ?? "") >= (seen.date ?? "")) latest.set(r.ocid, r);
  }
  return [...latest.values()]
    .filter((r) => r.tender?.status === "active" && r.tender.tenderPeriod?.endDate && Date.parse(r.tender.tenderPeriod.endDate) >= now.getTime())
    .map(seaoNotice);
}

export function seaoSource(fetcher: typeof fetch = fetch): PortalSource {
  return {
    id: "seao",
    name: "SEAO (Quebec)",
    home: "https://seao.gouv.qc.ca/",
    missing: () => null,
    async read(_since, now) {
      const res = await fetcher(SEAO_DATASET, PORTAL_FETCH_INIT(30_000));
      if (!res.ok) throw new Error(`Données Québec answered ${res.status}.`);
      const files = weeklyFiles(((await res.json()) as { result?: { resources?: CkanResource[] } }).result?.resources ?? [], now);
      const byId = new Map<string, PortalNotice>();
      // One file at a time, so only one week's JSON (about 20 MB) is in memory at once. A later week's release of the same tender wins.
      for (const f of files) {
        const week = await fetcher(f.url, PORTAL_FETCH_INIT(120_000));
        if (!week.ok) throw new Error(`SEAO's file for the week ending ${f.end} answered ${week.status}.`);
        for (const n of openTenders(((await week.json()) as { releases?: SeaoRelease[] }).releases ?? [], now)) byId.set(n.notice_id, n);
      }
      return [...byId.values()].sort((a, b) => a.posted.localeCompare(b.posted));
    },
  };
}
