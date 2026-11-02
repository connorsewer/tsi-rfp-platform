import { readFileSync } from "node:fs";
import { join } from "node:path";

let cached: string | null = null;

/**
 * The id `next build` wrote for the code this server runs. A page compares it with the id it was
 * served under to learn that a deploy replaced its code (D-335). `dev` when there is no build.
 */
export function currentBuild(): string {
  if (cached) return cached;
  try {
    cached = readFileSync(join(process.cwd(), ".next", "BUILD_ID"), "utf8").trim() || "dev";
  } catch {
    cached = "dev";
  }
  return cached;
}
