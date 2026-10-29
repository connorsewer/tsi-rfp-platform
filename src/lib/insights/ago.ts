/**
 * "just now", "1 minute ago", "5 minutes ago", "2 hours ago", "3 days ago": how long since `iso`,
 * in whole units, for the Insights facts line (D-326). Client-safe.
 */
export function agoWords(iso: string, nowMs: number): string {
  const s = Math.max(0, Math.floor((nowMs - new Date(iso).getTime()) / 1000));
  if (Number.isNaN(s) || s < 60) return "just now";
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"} ago`;
  if (s < 3600) return unit(Math.floor(s / 60), "minute");
  if (s < 86_400) return unit(Math.floor(s / 3600), "hour");
  return unit(Math.floor(s / 86_400), "day");
}
