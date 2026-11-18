import { fork } from "node:child_process";
import fs from "node:fs";

/**
 * Runs heavy page work (drawing pages, reading them with the OCR engine) in a child process of its
 * own, so a page that takes too long, memory over the limit or the whole run's time ends it cleanly
 * instead of the server. The child is a plain .mjs (the Next build doesn't bundle it) that sends:
 * `{ type: "page", mb?, ... }` after each page (re-arms the page timer), `{ type: "rss", mb }`,
 * `{ type: "error", message? }` and `{ type: "done", result? }`. Nothing is kept warm: the child ends after every run.
 */

export interface ChildLimits {
  /** One page's time. */
  pageTimeoutMs: number;
  /** The whole run's time. */
  totalTimeoutMs: number;
  /** The child's memory, in MB, over which it is ended. */
  memoryLimitMb: number;
}

export type ChildStopWhy = "timeout" | "memory" | "error";

/** What a person reads when the child is stopped, in the caller's words. */
export interface ChildWords {
  pageTimeout: string;
  totalTimeout: string;
  memory: string;
  /** The child failed; `detail` is its own message, when it sent one. */
  failed: (detail?: string) => string;
  /** The child went away before it said it was done. */
  stoppedEarly: string;
}

export interface ChildRun<D> {
  /** The child's `done` message's `result`, or null when it was stopped. */
  result: D | null;
  stop: { why: ChildStopWhy; message: string } | null;
}

interface ChildMessage {
  type: string;
  mb?: number;
  message?: string;
  result?: unknown;
}

/** The child's resident memory in MB from /proc, or undefined where there is none (its own reports stand in). */
function residentMb(pid: number | undefined): number | undefined {
  if (!pid) return undefined;
  try {
    const pages = Number(fs.readFileSync(`/proc/${pid}/statm`, "utf8").split(" ")[1]);
    return Number.isFinite(pages) ? Math.round((pages * 4096) / (1024 * 1024)) : undefined;
  } catch {
    return undefined;
  }
}

/** Runs `script` with `arg` (sent as JSON on its command line) under `limits`; `onPage` sees every page message. Never throws. */
export function runGuardedChild<P extends ChildMessage, D = unknown>(
  script: string,
  arg: unknown,
  limits: ChildLimits,
  words: ChildWords,
  onPage: (m: P) => void,
  opts: { env?: NodeJS.ProcessEnv } = {},
): Promise<ChildRun<D>> {
  return new Promise<ChildRun<D>>((resolve) => {
    let stop: ChildRun<D>["stop"] = null;
    let result: D | null = null;
    // `execArgv: []`: the child must not inherit a debugger or loader flag from the server.
    const child = fork(/* turbopackIgnore: true */ script, [JSON.stringify(arg)], { execArgv: [], ...(opts.env ? { env: opts.env } : {}), stdio: ["ignore", "ignore", "ignore", "ipc"] });
    let settled = false;
    let pageTimer: NodeJS.Timeout;
    const armPage = () => {
      clearTimeout(pageTimer);
      pageTimer = setTimeout(() => end("timeout", words.pageTimeout), limits.pageTimeoutMs);
    };
    const totalTimer = setTimeout(() => end("timeout", words.totalTimeout), limits.totalTimeoutMs);
    const memory = setInterval(() => {
      const mb = residentMb(child.pid);
      if (mb !== undefined && mb > limits.memoryLimitMb) end("memory", words.memory);
    }, 250);
    function finish() {
      if (settled) return;
      settled = true;
      clearTimeout(pageTimer);
      clearTimeout(totalTimer);
      clearInterval(memory);
      // Never left running: the child ends itself when it's done; this is for the one that doesn't.
      setTimeout(() => child.kill("SIGKILL"), 2000).unref();
      resolve({ result: stop ? null : result, stop });
    }
    function end(why: ChildStopWhy, message: string) {
      if (settled) return;
      stop = { why, message };
      child.kill("SIGKILL");
      finish();
    }
    armPage();
    child.on("message", (m: ChildMessage) => {
      if (settled) return;
      if (m.type === "page") {
        onPage(m as P);
        armPage();
      }
      if ((m.type === "rss" || m.type === "page") && (m.mb ?? 0) > limits.memoryLimitMb) end("memory", words.memory);
      if (m.type === "error") end("error", words.failed(m.message));
      if (m.type === "done") {
        result = (m.result ?? null) as D | null;
        finish();
      }
    });
    child.on("error", (err) => end("error", words.failed(err.message)));
    // `disconnect`, not `exit`: the child's last messages (its pages, its "done") are delivered before the channel closes.
    child.on("disconnect", () => {
      if (!settled && !stop) stop = { why: "error", message: words.stoppedEarly };
      finish();
    });
  });
}
