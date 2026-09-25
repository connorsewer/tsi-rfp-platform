/**
 * Audit U3-31: a check's detail as an outside expert reads it on a review link. Internal codes
 * ("(D1 overlay, pending sign-off)", "(D3, Budish (Compliance))"), registry plumbing and the
 * superseded row are for the team, not for the expert; the finding itself stays word for word.
 */
export function expertDetail(detail: string): string {
  return detail
    .replace(/\s*\((?:registry|[^()]*overlay[^()]*|D\d+(?:[^()]|\([^()]*\))*)\)/g, "")
    .replace(/\s*It supersedes the registry row, which says [^.]*\./g, "")
    .replace(/\bthe registry's certifications row\b/g, "TSI's records")
    .replace(/\bthe registry says\b/g, "TSI's records say")
    .replace(/\bregistry says\b/g, "TSI's records say")
    .replace(/\s{2,}/g, " ")
    .trim();
}
