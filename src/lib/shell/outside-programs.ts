import { spawnSync } from "node:child_process";

/**
 * D-386. The programs outside Node that the running app starts, and how to ask each one it is there.
 * The slim run image has only what its Dockerfile installs, and a call to a missing program fails only
 * when someone uses that feature: every Word file failed to read on live for this reason (#905). So:
 * - outside-programs.test.ts fails when code starts a program this list does not name, or when the
 *   Dockerfile's run stage does not install one the base image lacks;
 * - CI's image job builds and starts the image, then runs missingPrograms() inside it with docker exec,
 *   and fails when one is missing;
 * - on a running site, the deep health check names it and the log carries an error.
 * The plain healthcheck never fails for it: the service has a volume, so Railway stops the old copy
 * before the new one starts, and a failed healthcheck would leave the site down until a rollback (D-107).
 */
export const OUTSIDE_PROGRAMS = {
  /** Word files: lib/retrieve/import reads their parts with `unzip -p`. Installed in the Dockerfile's run stage. */
  unzip: ["-v"],
  /** Backups and data packs (lib/backup, scripts/start-hosted.sh). Part of the Debian base image. */
  tar: ["--version"],
} as const satisfies Record<string, readonly string[]>;

export type OutsideProgram = keyof typeof OUTSIDE_PROGRAMS;

let allThere = false;

/**
 * The listed programs this machine cannot run. Once all are found the answer is kept for the process,
 * since a program does not go away while it runs; a miss is asked again next time, so a check that
 * failed by chance (a busy machine) does not stick.
 */
export function missingPrograms(): OutsideProgram[] {
  if (allThere) return [];
  const missing = (Object.keys(OUTSIDE_PROGRAMS) as OutsideProgram[]).filter((name) => {
    const r = spawnSync(name, [...OUTSIDE_PROGRAMS[name]], { stdio: "ignore", timeout: 5_000 });
    return r.error !== undefined || r.status !== 0;
  });
  allThere = missing.length === 0;
  return missing;
}
