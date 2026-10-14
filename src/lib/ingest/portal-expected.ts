/**
 * Whether the portal checks apply. Only a method the RFP names without a portal turns them off:
 * nothing recorded yet, a portal or a mix of ways all keep them. Pure, so the Triage fields can
 * call it in the browser.
 */
export function portalExpected(methods: readonly string[]): boolean {
  return methods.length === 0 || methods.includes("portal") || methods.includes("mixed");
}
