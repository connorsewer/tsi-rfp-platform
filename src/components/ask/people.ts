"use client";

import { useEffect, useState } from "react";
import type { Person } from "./mentions";

/** R5b: everyone on People, for the composer's "@", read once when the panel opens; null until read or when it can't be. */
export function usePeople(): Person[] | null {
  const [people, setPeople] = useState<Person[] | null>(null);
  useEffect(() => {
    let current = true;
    fetch("/api/ask/people", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<{ people?: unknown }>) : null))
      .then((body) => {
        if (!current || !Array.isArray(body?.people)) return;
        setPeople(body.people.filter((p): p is Person => typeof p?.person_id === "string" && typeof p?.name === "string"));
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, []);
  return people;
}
