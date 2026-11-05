import { spawnSync } from "node:child_process";

/**
 * D-386. The programs outside Node that the running app starts, and how to ask each one it is there.
 * The slim run image has only what its Dockerfile installs, and a call to a missing program fails only
 * when someone uses that feature: every Word file failed to read on live for this reason (#905). So:
 * - outside-programs.test.ts fails when code starts a program this list does not name, or when the
 *   Dockerfile's run stage does not install one the base image lacks;
 * - /api/health answers 503 while one is missing, so Railway keeps the running copy and fails the deploy.
 */
export const OUTSIDE_PROGRAMS = {
  /** Word files: lib/retrieve/import reads their parts with `unzip -p`. Installed in the Dockerfile's run stage. */
  unzip: ["-v"],
  /** Backups and data packs (lib/backup, scripts/start-hosted.sh). Part of the Debian base image. */
  tar: ["--version"],
} as const satisfies Record<string, readonly string[]>;

export type OutsideProgram = keyof typeof OUTSIDE_PROGRAMS;

let checked: OutsideProgram[] | null = null;

/** The listed programs this machine cannot run. Asked once per process: a program does not come or go while it runs. */
export function missingPrograms(): OutsideProgram[] {
  checked ??= (Object.keys(OUTSIDE_PROGRAMS) as OutsideProgram[]).filter((name) => {
    const r = spawnSync(name, [...OUTSIDE_PROGRAMS[name]], { stdio: "ignore", timeout: 5_000 });
    return r.error !== undefined || r.status !== 0;
  });
  return checked;
}
