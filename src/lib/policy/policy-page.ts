import { eq } from "drizzle-orm";
import { policyEntries } from "@/config/policy";
import type { Db } from "@/lib/domain/db";
import { accounts, people } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import { proposedValue } from "./values";
import { policyView, type PolicyViewRow } from "./policy-view";

/**
 * policy.md (WO-UI-29). The Policy page's rows: every value the code proposes (src/config/policy.ts),
 * with the super admin who approved or changed one named from the accounts (D-090).
 */
export function policyPage(db: Db): PolicyViewRow[] {
  const roster = new Map(
    db
      .select({ actor_id: accounts.actor_id, name: people.name })
      .from(accounts)
      .innerJoin(people, eq(people.person_id, accounts.person_id))
      .all()
      .map((r) => [r.actor_id, r.name]),
  );
  return policyView(policyEntries(), { nameOf: (id) => actorName(id, roster), proposedOf: proposedValue });
}
