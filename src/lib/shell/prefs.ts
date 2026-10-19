/** Shell preferences in cookies, so the server renders the right size on first paint (shell.md). */
export const PREF_COOKIES = {
  rail: "tsi_rail",
  density: "tsi_density",
  evidenceWidth: "tsi_ev_width",
  /** D-164. The time zone picked in this browser while sign-in is off. */
  zone: "tsi_zone",
  /** D-258. Library › Entries as the reading list or the table, kept per browser. */
  libraryLayout: "tsi_library_view",
  /** A super admin looking at the app as a writer does (view-as.ts). Read only for a super admin; it never changes what they may record. */
  viewAs: "tsi_view_as",
} as const;

export type Density = "comfortable" | "compact";

export const EVIDENCE_WIDTH = { default: 400, min: 320, max: 560 } as const;

export function clampEvidenceWidth(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return EVIDENCE_WIDTH.default;
  return Math.round(Math.min(EVIDENCE_WIDTH.max, Math.max(EVIDENCE_WIDTH.min, n)));
}

/** Client only. Forgets a preference, so the default comes back. */
export function clearPref(name: string) {
  document.cookie = `${name}=; path=/; max-age=0; samesite=lax`;
}

/** Client only. One year, whole site. */
export function setPref(name: string, value: string) {
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=31536000; samesite=lax`;
}
