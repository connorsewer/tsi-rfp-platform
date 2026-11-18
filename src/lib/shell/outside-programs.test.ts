import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OUTSIDE_PROGRAMS, missingPrograms } from "./outside-programs";

const ROOT = process.cwd();

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx|js|mjs)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Every program the app's code starts by name: the first string given to spawn, spawnSync, execFile or a promisified execFile. */
// The scan reads only a name written as a string in the call. A name held in a variable (spawn(cmd, ...)) is not seen,
// so code that starts a program that way must name it in OUTSIDE_PROGRAMS by hand.
function startedPrograms(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of files(join(ROOT, "src"))) {
    const text = readFileSync(file, "utf8");
    if (!/["'](node:)?child_process["']/.test(text)) continue;
    const runners = ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync"];
    const wrapped = [...text.matchAll(/const (\w+) = (?:\w+\.)?promisify\((?:\w+\.)?(?:execFile|exec)\)/g)].map((m) => m[1]);
    const call = new RegExp(`\\b(?:${[...runners, ...wrapped].join("|")})\\(\\s*["'\`]([^"'\`\\s]+)`, "g");
    for (const m of text.matchAll(call)) found.set(m[1], file.slice(ROOT.length + 1));
  }
  return found;
}

describe("outside programs (D-386)", () => {
  it("lists every program the app starts", () => {
    const started = startedPrograms();
    expect(started.size).toBeGreaterThan(0);
    for (const [name, file] of started) expect(Object.keys(OUTSIDE_PROGRAMS), `${file} starts ${name}`).toContain(name);
  });

  it("has the Dockerfile's run stage install each one the Debian base image lacks", () => {
    const docker = readFileSync(join(ROOT, "Dockerfile"), "utf8");
    const run = docker.slice(docker.lastIndexOf("\nFROM "));
    const installed = [...run.matchAll(/apt-get install[^&]*/g)].flatMap((m) => m[0].split(/\s+/));
    const inBase = ["tar"];
    for (const name of Object.keys(OUTSIDE_PROGRAMS)) expect(inBase.includes(name) || installed.includes(name), `the run stage installs ${name}`).toBe(true);
  });

  it("finds none missing on a machine that has them all", () => {
    expect(missingPrograms()).toEqual([]);
  });
});
