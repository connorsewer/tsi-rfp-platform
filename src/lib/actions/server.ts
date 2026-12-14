import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { keeper, superAdmin, writer } from "@/lib/shell/me";
import { refreshOf, runAction, type ActionDef, type Who } from "./define";
import type { PrincipalResult } from "./principal";
import type { ActionRefusal } from "./refusal";
import { REGISTRY, type ActionName, type Registry } from "./registry";
import { log } from "@/lib/log/logger";

/**
 * The page's side of an action. A `"use server"` file exports
 * `export const x = serverAction("name", (…the button's arguments) => input)`: the button keeps
 * its arguments, and the definition runs for the person at the button through `runAction`.
 * The parity guard and the gate table read that line's text (`shell/action-scan.ts`).
 */

/**
 * The person at the button. It lives here, not in `./principal`, because it reads the request:
 * `writer()` and `superAdmin()` wrap `currentMe()`, so a viewer, a signed-out request and the admin
 * password (D-075, `admin: true`) refuse exactly as the buttons always have.
 */
export async function principalFromRequest(who: Who, name: string): Promise<PrincipalResult> {
  const gate = who === "super_admin" ? await superAdmin() : who === "keeper" ? await keeper() : await writer();
  if (!gate.ok) return gate;
  const { personId, actorId, role } = gate.me;
  return { ok: true, principal: { person_id: personId, actor_id: actorId, role, via: "button", correlation_id: `${name}-${randomUUID()}` } };
}

type InputOf<N extends ActionName> = Registry[N] extends { readonly input: infer S extends z.ZodType } ? z.input<S> : never;
type ResultOf<N extends ActionName> = Registry[N] extends { run(...args: never[]): infer R } ? Awaited<R> : never;
/** The button hands over every field of the input; the definition's schema checks the values. */
type Fields<T> = { [K in keyof T]: unknown };

/** D-430: whether a result sends the page again. A refusal never does, unless it asks to (`refresh: true`). */
export function refreshes(result: unknown): boolean {
  if (!result || typeof result !== "object") return true;
  const r = result as { ok?: unknown; refresh?: unknown };
  return r.ok !== false || r.refresh === true;
}

export function serverAction<N extends ActionName, A extends unknown[]>(name: N, toInput: (...args: A) => Fields<InputOf<N>>) {
  const def = REGISTRY[name] as unknown as ActionDef;
  return async (...args: A): Promise<ResultOf<N> | ActionRefusal> => {
    const who = await principalFromRequest(def.who, def.name);
    if (!who.ok) return who;
    let ran: { input: unknown } | undefined;
    const start = performance.now();
    const result = await runAction(def, who.principal, toInput(...args), { ran: (input) => (ran = { input }) });
    // How long the act itself took. The request's total, in Railway's HTTP log, also holds the page sent again, so
    // the two together say which half of a slow press to cut (PECO's Requirements acts take about 1.5 s on live).
    log.info("act", "ran", { act: def.name, act_ms: Math.round(performance.now() - start), refreshes: !!ran && refreshes(result) });
    // A refused act changed nothing, so the page is not sent again. A refresh here was applied by the browser at the
    // address from before the press, which dropped any filter chosen while the act was on its way (Requirements, #816),
    // and threw away an editor's unsaved words when the page came back with someone else's newer version (D-430).
    // Every `ok: false` counts, coded or not; one that needs the page read again says so with `refresh: true`.
    if (ran && refreshes(result)) for (const path of refreshOf(def, ran.input)) revalidatePath(path, "layout");
    return result as ResultOf<N> | ActionRefusal;
  };
}
