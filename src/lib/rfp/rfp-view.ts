import { eq } from "drizzle-orm";
import type { RfpView } from "@/lib/domain/enums";
import type { Db } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";

/** D-516. A stored value as a view, or Full: an unset or hand-edited value never turns Lite on. */
export function rfpViewOf(value: unknown): RfpView {
  return value === "lite" ? "lite" : "full";
}

/**
 * D-516. Lite or Full as kept on a person's People row, for a reader with no request (Ask's RFP view). With
 * sign-in off the choice is a browser cookie this cannot see, so it reads Full there; the request's own reader is `myRfpViewChoice`.
 */
export function rfpViewOfPerson(db: Db, personId: string): RfpView {
  return rfpViewOf(db.select({ rfp_view: people.rfp_view }).from(people).where(eq(people.person_id, personId)).get()?.rfp_view);
}
