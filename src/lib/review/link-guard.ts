import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { sessionPerson } from "@/lib/auth/accounts";
import type { Db } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { packetEntries } from "@/lib/library/recheck-packets";
import { SESSION_COOKIE } from "@/lib/shell/actor";
import { firstName } from "@/lib/text/first-name";
import { expertLinkByToken } from "./expert-page";
import { resolveReviewLink } from "./review-links";

/**
 * D-341. A link records its acts as the person it names, so a Signet person must not answer on someone
 * else's link, even by mistake. When a browser signed in to Signet as one person opens a link that names
 * another, the page shows without its answer boxes and every act through the link is refused. The check
 * is on the signed-in person, never on a cookie being there: an expert inside TSI may have an account,
 * and their own link works for them. A private window has no sign-in, so the record of who copied a link
 * is the real check there.
 */

/** The person a link names: an item's reviewer, the person on an expert link, or a packet's reviewer. */
export function linkPersonOf(db: Db, token: string): string | null {
  const link = resolveReviewLink(db, token);
  if (link.state !== "unknown") return link.request.reviewer_person_id;
  const expert = expertLinkByToken(db, token);
  if (expert) return expert.person_id;
  const first = packetEntries(db, token)[0]?.link;
  return first && first.state !== "unknown" ? first.request.reviewer_person_id : null;
}

export interface Locked {
  /** The sentence the page and every refused act show. */
  text: string;
  /** The person the link names, for the way to their page inside Signet. */
  person_id: string;
}

/** Why this browser may not answer through the link, or null when it may. */
export function lockedFor(db: Db, token: string, session: string | undefined): Locked | null {
  const me = sessionPerson(db, session);
  if (!me) return null;
  const person = linkPersonOf(db, token);
  if (!person || person === me.personId) return null;
  const name = db.select({ name: people.name }).from(people).where(eq(people.person_id, person)).get()?.name ?? "someone else";
  return { text: `This link is for ${name}. You are signed in to Signet as ${firstName(me.name)}, so you cannot answer here.`, person_id: person };
}

/** The same check for the request being served. */
export async function linkLocked(db: Db, token: string): Promise<Locked | null> {
  return lockedFor(db, token, (await cookies()).get(SESSION_COOKIE)?.value);
}
