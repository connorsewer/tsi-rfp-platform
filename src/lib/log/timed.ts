import { log } from "./logger";

type Fields = Record<string, unknown>;

/** Runs `f` and logs one info line with how long it took (`ms`), plus any fields its result gives. */
export function timed<T>(scope: string, message: string, f: () => T, fields: (result: T) => Fields = () => ({})): T {
  const start = performance.now();
  const result = f();
  log.info(scope, message, { ...fields(result), ms: Math.round(performance.now() - start) });
  return result;
}
