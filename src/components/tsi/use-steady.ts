"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";

interface Held<T> {
  sent: T[];
  out: T[];
  json: Map<string, string>;
}

/** Each row of `sent`, or the row in `held` with the same id and the same content. */
function steady<T extends { id: string }>(held: Held<T> | null, sent: T[]): Held<T> {
  const before = new Map(held?.out.map((row) => [row.id, row]));
  const json = new Map<string, string>();
  const out = sent.map((row) => {
    const text = JSON.stringify(row);
    json.set(row.id, text);
    return held?.json.get(row.id) === text ? before.get(row.id)! : row;
  });
  return { sent, out, json };
}

/**
 * A server refresh after an act sends every row as a new object, even the rows the act did not touch, so every memoized
 * row draws again: about 1.5 s on a 750-row Requirements list (PECO). This hands back the earlier object for each row
 * whose content is the same, so only the rows the act changed draw. Rows are plain data from the server, compared as
 * JSON once per refresh (about 20 ms at 750 rows), never on a press in the page.
 */
export function useSteadyRows<T extends { id: string }>(sent: T[]): T[] {
  const [held, setHeld] = useState(() => steady(null, sent));
  if (held.sent === sent) return held.out;
  // React's pattern for state that follows a prop: set during render, and React draws again before it paints.
  const next = steady(held, sent);
  setHeld(next);
  return next.out;
}

/** As `useSteadyRows`, for one value of plain data the server sends (a list of people, a count): the earlier object while its content is the same. */
export function useSteady<T>(sent: T): T {
  const [held, setHeld] = useState(() => ({ seen: sent, out: sent, json: JSON.stringify(sent) ?? "" }));
  if (held.seen === sent) return held.out;
  const json = JSON.stringify(sent) ?? "";
  const out = json === held.json ? held.out : sent;
  setHeld({ seen: sent, out, json });
  return out;
}

type Fn = (...args: unknown[]) => unknown;

/**
 * The server's acts as one object that keeps its identity across refreshes, each calling the act the latest render
 * was handed (a refresh hands new references to the same acts). An act the page was not handed stays undefined.
 */
export function useSteadyActs<T extends object>(sent: T | undefined): T | undefined {
  const latest = useRef(sent as Record<string, Fn | undefined> | undefined);
  useLayoutEffect(() => {
    latest.current = sent as Record<string, Fn | undefined> | undefined;
  });
  const names = sent ? Object.entries(sent).flatMap(([k, v]) => (typeof v === "function" ? [k] : [])).sort().join(" ") : null;
  return useMemo(() => {
    if (names === null) return undefined;
    const out: Record<string, Fn> = {};
    for (const k of names ? names.split(" ") : []) out[k] = (...args) => latest.current![k]!(...args);
    return out as T;
  }, [names]);
}
