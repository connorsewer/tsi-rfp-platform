/** "$48.6M", "$950K", "$1,200". Estimated values, so one decimal is as precise as they deserve. */
export function money(usd: number): string {
  if (usd >= 1_000_000) return `$${(usd / 1_000_000).toFixed(usd >= 10_000_000 ? 0 : 1)}M`;
  if (usd >= 10_000) return `$${Math.round(usd / 1_000)}K`;
  return `$${Math.round(usd).toLocaleString("en-US")}`;
}

/** The neutral data ramp: ink for the series that matters, the gray that recedes for the rest. */
export const SERIES = "var(--data-1)";
export const RECEDE = "var(--data-3)";
