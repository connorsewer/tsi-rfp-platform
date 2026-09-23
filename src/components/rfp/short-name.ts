/** "Saskatchewan Government Insurance" + "26-26" reads as "SGI RFP 26-26" (shell.md: short name in the breadcrumb). */
export function rfpShortName(rfp: { rfp_name: string; issuer_name: string; solicitation_number: string | null }): string {
  if (rfp.solicitation_number) {
    const words = rfp.issuer_name.replace(/\(.*?\)/g, "").split(/\s+/).filter((w) => /^[A-Z]/.test(w));
    const issuer = words.length >= 2 ? words.map((w) => w[0]).join("") : rfp.issuer_name;
    return `${issuer} RFP ${rfp.solicitation_number}`;
  }
  return rfp.rfp_name.length > 40 ? `${rfp.rfp_name.slice(0, 38).trimEnd()}…` : rfp.rfp_name;
}
