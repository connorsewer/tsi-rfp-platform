import type { RfxType } from "@/lib/domain/enums";
import { parseCsv } from "../csv";
import { OPEN_LOOK_BACK_DAYS, PORTAL_FETCH_INIT, type PortalNotice, type PortalSource } from "../types";

/**
 * D-143. CanadaBuys, the Government of Canada's tender site, through its open data file of every
 * open tender notice (Open Government Licence, no key, refreshed through the day). Federal
 * departments and Crown corporations: TSI Canada's collections and contact-centre work.
 */

export const CANADABUYS_OPEN = "https://canadabuys.canada.ca/opendata/pub/openTenderNotice-ouvertAvisAppelOffres.csv";

const RFX: Array<[RegExp, RfxType]> = [
  [/request for proposal/i, "rfp"],
  [/request for information|letter of interest/i, "rfi"],
  [/request for quotation/i, "rfq"],
  [/invitation to tender/i, "itb"],
];

const cells = (s: string | undefined) => (s ?? "").split(/\r?\n|,\s*(?=https?:)/).map((x) => x.trim()).filter(Boolean);

/** One open-data row as a notice. Pure. */
export function canadaBuysNotice(r: Record<string, string>): PortalNotice {
  const type = r["noticeType-avisType-eng"]?.trim() || null;
  const ref = r["referenceNumber-numeroReference"]!.trim();
  const title = r["title-titre-eng"]?.trim() || r["title-titre-fra"]?.trim() || "Untitled notice";
  return {
    source: "canadabuys",
    notice_id: ref,
    solicitation_number: r["solicitationNumber-numeroSollicitation"]?.trim() || null,
    title,
    // Both languages: a notice written in French still matches the French phrases.
    description: [r["tenderDescription-descriptionAppelOffres-eng"], r["tenderDescription-descriptionAppelOffres-fra"], r["title-titre-fra"]].filter(Boolean).join("\n").trim(),
    buyer: r["contractingEntityName-nomEntitContractante-eng"]?.trim() || "A Government of Canada buyer",
    office: r["endUserEntitiesName-nomEntitesUtilisateurFinal-eng"]?.trim() || null,
    contact: r["contactInfoName-informationsContactNom"] || r["contactInfoEmail-informationsContactCourriel"] ? { name: r["contactInfoName-informationsContactNom"]?.trim() || null, email: r["contactInfoEmail-informationsContactCourriel"]?.trim() || null } : null,
    posted: r["publicationDate-datePublication"]?.trim() ?? "",
    due: r["tenderClosingDate-appelOffresDateCloture"]?.trim() || null,
    notice_type: type,
    rfx_type: RFX.find(([re]) => re.test(type ?? ""))?.[1] ?? null,
    codes: { unspsc: cells(r["unspsc"]).map((c) => c.replace(/^\*/, "")), gsin: cells(r["gsin-nibs"]).map((c) => c.replace(/^\*/, "")) },
    set_aside: null,
    set_aside_label: null,
    url: r["noticeURL-URLavis-eng"]?.trim() || `https://canadabuys.canada.ca/en/tender-opportunities/tender-notice/${ref}`,
    documents: cells(r["attachment-piecesJointes-eng"]),
    country: "CA",
  };
}

export function canadaBuysSource(fetcher: typeof fetch = fetch): PortalSource {
  return {
    id: "canadabuys",
    name: "CanadaBuys",
    home: "https://canadabuys.canada.ca/en/tender-opportunities",
    missing: () => null,
    // Every open tender published in the last OPEN_LOOK_BACK_DAYS: the file holds only open notices, and a late-published one still gets read.
    async read(_since, now) {
      const res = await fetcher(CANADABUYS_OPEN, PORTAL_FETCH_INIT(120_000));
      if (!res.ok) throw new Error(`CanadaBuys answered ${res.status}.`);
      const day = new Date(now.getTime() - OPEN_LOOK_BACK_DAYS * 86_400_000).toISOString().slice(0, 10);
      return parseCsv(await res.text())
        .filter((r) => r["referenceNumber-numeroReference"] && (r["publicationDate-datePublication"] ?? "") >= day && !/cancel/i.test(r["tenderStatus-appelOffresStatut-eng"] ?? ""))
        .map(canadaBuysNotice)
        .sort((a, b) => a.posted.localeCompare(b.posted));
    },
  };
}
