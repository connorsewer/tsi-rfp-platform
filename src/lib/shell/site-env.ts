/**
 * Which copy of the site this is. Railway sets RAILWAY_ENVIRONMENT_NAME; anything but
 * production (the staging copy, a PR copy) gets a marker so no one does real work there (D-089).
 */
export function isStagingCopy(env: Record<string, string | undefined> = process.env): boolean {
  const name = env.RAILWAY_ENVIRONMENT_NAME?.trim().toLowerCase();
  return Boolean(name) && name !== "production";
}
