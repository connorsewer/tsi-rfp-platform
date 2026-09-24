/**
 * Demo-only affordances: the "Demo data" marker, the self-seeding intake queue and the
 * demo package loader (audit T-09). On by default on the laptop, off on a hosted copy
 * (SITE_PASSWORD is always set there), where the library is TSI's real content.
 * DEMO_MODE=1 or DEMO_MODE=0 overrides either way.
 */
export function isDemoMode(env: Record<string, string | undefined> = process.env): boolean {
  if (env.DEMO_MODE === "1") return true;
  if (env.DEMO_MODE === "0") return false;
  return !env.SITE_PASSWORD;
}
