import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * D-428. Why the weekly walk must not start, or null. It spends nothing and touches nothing live: no AI
 * provider key in the environment, a server on 127.0.0.1 only, and the database and stored files inside the
 * walk's own temp folder.
 */
export const PROVIDER_KEYS = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "TYPESAFE_API_KEY", "GOOGLE_API_KEY", "AZURE_API_KEY", "SAM_API_KEY"];

export function walkRefusal(env: Record<string, string | undefined>, where: { baseURL: string; db: string; dir: string }): string | null {
  const keys = PROVIDER_KEYS.filter((k) => env[k]?.trim());
  if (keys.length) return `An AI provider key is set (${keys.join(", ")}). The walk spends nothing: run it without one.`;
  if (new URL(where.baseURL).hostname !== "127.0.0.1") return `The walk runs only on its own server at 127.0.0.1, never on ${new URL(where.baseURL).hostname}.`;
  const inside = path.relative(path.resolve(where.dir), path.resolve(where.db));
  if (!where.dir || inside.startsWith("..") || path.isAbsolute(inside)) return "The walk's database must be inside its own temp folder.";
  return null;
}

/**
 * The app keeps every file it stores under data/ in its folder (uploads, packages, intake, exports). During the
 * walk data/ is a link into the temp folder, so nothing it writes stays behind. A data/ that is already there
 * is someone's own: the walk refuses rather than touch it.
 */
export const DATA = path.resolve("data");

export function linkData(dir: string): string | null {
  let st: fs.Stats | null = null;
  try {
    st = fs.lstatSync(DATA);
  } catch {
    // Not there: the usual case in a fresh checkout.
  }
  if (st && !st.isSymbolicLink()) return "data/ already exists in this folder. The walk keeps its files apart: run it in a fresh checkout.";
  // A link left by an earlier walk goes; a link to anywhere else is someone's own files.
  if (st && !walkLink()) return "data/ is a link to another folder. The walk keeps its files apart: run it in a fresh checkout.";
  if (st) fs.unlinkSync(DATA);
  const target = path.join(dir, "data");
  fs.mkdirSync(target, { recursive: true });
  fs.symlinkSync(target, DATA, "dir");
  return null;
}

/** Whether data/ is a link into a walk's own temp folder (os.tmpdir()/signet-walk-…), the only link the walk removes. */
export function walkLink(link: string = DATA, tmp: string = os.tmpdir()): boolean {
  try {
    if (!fs.lstatSync(link).isSymbolicLink()) return false;
    const inside = path.relative(path.resolve(tmp), path.resolve(path.dirname(link), fs.readlinkSync(link)));
    return !inside.startsWith("..") && !path.isAbsolute(inside) && inside.split(path.sep)[0].startsWith("signet-walk-");
  } catch {
    return false;
  }
}

export function unlinkData() {
  try {
    if (walkLink()) fs.unlinkSync(DATA);
  } catch {
    // Already gone.
  }
}
