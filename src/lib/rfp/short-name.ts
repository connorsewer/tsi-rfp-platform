/** "SGI RFP 26-26" from the issuer and number; "Denver Health RFP 1190" when the number sits in the name. */
export function rfpShortName(rfp: { rfp_name: string; issuer_name: string; solicitation_number: string | null }): string {
  // Audit UI (Today rows): a number written into the name counts, so the row doesn't clip twice.
  const number = rfp.solicitation_number ?? /\bRF[PQI]\s*(?:No\.?|#)?\s*([A-Z]*\d[\w-]*)/i.exec(rfp.rfp_name)?.[1] ?? null;
  if (number) {
    const words = rfp.issuer_name.replace(/\(.*?\)/g, "").split(/\s+/).filter((w) => /^[A-Z]/.test(w));
    // Three words or more read as their initials (SGI); two stay whole (Denver Health).
    const issuer = words.length >= 3 ? words.map((w) => w[0]).join("") : rfp.issuer_name.trim();
    // A number that already names its kind ("RFP-2026-117", "RFQ 55") is kept as the buyer wrote it, not doubled.
    return /^RF[PQI]\b/i.test(number) ? `${issuer} ${number}` : `${issuer} RFP ${number}`;
  }
  if (rfp.rfp_name.length <= 40) return rfp.rfp_name;
  // Cut on a word, not mid-word.
  const cut = rfp.rfp_name.slice(0, 38);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 20 ? cut.lastIndexOf(" ") : 38).replace(/[\s&,·-]+$/, "")}…`;
}
