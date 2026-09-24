/**
 * US dollars in copy (audit CS-10). Each variant matches a way the app already wrote money, so
 * moving a screen onto these changes no text. Pure string work, safe in client components.
 */

/** "$1.50": a fixed number of decimals (2 by default), no grouping. Spend and per-draft costs. */
export function usd(n: number, digits = 2): string {
  return `$${n.toFixed(digits)}`;
}

/** "$0.004" under a cent, "$0.25" from a cent up: small AI costs that would otherwise read "$0.00". */
export function usdFine(n: number): string {
  return usd(n, n < 0.01 ? 3 : 2);
}

/** "$1,250.5", "$40": grouped en-US, up to two decimals, no trailing zeros. Policy values. */
export function usdGrouped(n: number): string {
  return `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

/** "$48.6M", "$950K", "$1,200". Estimated contract values, so one decimal is as precise as they deserve. */
export function usdCompact(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 10_000) return `$${Math.round(n / 1_000)}K`;
  return `$${Math.round(n).toLocaleString("en-US")}`;
}
