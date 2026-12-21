/**
 * D-604. Checks the model of the RFP rows lock (models/rfp-reads/RfpRowsLock.tla) with TLC, once for each config
 * there. Each config's first line says what TLC must find: `pass`, or the invariant or property it must break.
 * A config that takes a safeguard out must break, so the model is proved to catch the mistake that safeguard stops.
 *
 *   npm run verify:reads
 *
 * TLC is the pinned release, downloaded once to ~/.cache/tla and checked by its sha256. Needs Java 11 or later.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TLA_VERSION = "v1.7.4";
const TLA_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const MODEL_DIR = path.join(process.cwd(), "models", "rfp-reads");
const SPEC = "RfpRowsLock.tla";

const sha256 = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function tlaJar(): string {
  const dir = path.join(os.homedir(), ".cache", "tla", TLA_VERSION);
  const jar = path.join(dir, "tla2tools.jar");
  if (!fs.existsSync(jar)) {
    fs.mkdirSync(dir, { recursive: true });
    execFileSync("curl", ["-sSLf", "-o", jar, `https://github.com/tlaplus/tlaplus/releases/download/${TLA_VERSION}/tla2tools.jar`], { stdio: "inherit" });
  }
  const got = sha256(jar);
  if (got !== TLA_SHA256) {
    fs.rmSync(jar);
    throw new Error(`tla2tools.jar ${TLA_VERSION} has sha256 ${got}, not ${TLA_SHA256}. It was removed; run again to download it.`);
  }
  return jar;
}

/** What TLC found: "pass", or the name of the invariant or property it broke. */
function outcome(out: string): string {
  if (/Model checking completed\. No error has been found\./.test(out)) return "pass";
  const invariant = /Invariant (\w+) is violated/.exec(out);
  if (invariant) return invariant[1];
  const property = /Temporal properties? (\w+ )?(?:was|were) violated/.exec(out);
  if (property) return property[1]?.trim() || "NoneForgotten";
  throw new Error(`TLC ended without a result:\n${out.slice(-2000)}`);
}

export function main(): void {
  const jar = tlaJar();
  const configs = fs.readdirSync(MODEL_DIR).filter((f) => f.endsWith(".cfg")).sort();
  if (!configs.length) throw new Error(`No configs in ${MODEL_DIR}.`);
  const failed: string[] = [];
  for (const cfg of configs) {
    const expect = /^\\\* expect: (\w+)/.exec(fs.readFileSync(path.join(MODEL_DIR, cfg), "utf8"))?.[1];
    if (!expect) throw new Error(`${cfg} must start with "\\* expect: pass" or the invariant or property it breaks.`);
    const meta = fs.mkdtempSync(path.join(os.tmpdir(), "tlc-"));
    const run = spawnSync("java", ["-XX:+UseParallelGC", "-cp", jar, "tlc2.TLC", "-config", cfg, "-workers", "auto", "-metadir", meta, "-deadlock", SPEC], { cwd: MODEL_DIR, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    fs.rmSync(meta, { recursive: true, force: true });
    for (const f of fs.readdirSync(MODEL_DIR)) if (f.includes("_TTrace_")) fs.rmSync(path.join(MODEL_DIR, f));
    const got = outcome(`${run.stdout}${run.stderr}`);
    console.log(`${got === expect ? "ok  " : "FAIL"} ${cfg}: expected ${expect}, TLC found ${got}`);
    if (got !== expect) failed.push(cfg);
  }
  if (failed.length) {
    console.error(`\nThe model of the RFP rows lock does not hold as expected in ${failed.join(", ")}. Read the trace: java -cp ${jar} tlc2.TLC -config <cfg> -deadlock ${SPEC} in ${MODEL_DIR}.`);
    process.exit(1);
  }
}

if (process.argv[1]?.endsWith("verify-reads.ts")) main();
