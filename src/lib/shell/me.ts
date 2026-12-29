import { eq } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { cache } from "react";
import { sessionPerson, type Me } from "@/lib/auth/accounts";
import { mayAdminister, mayEdit } from "@/lib/auth/may";
import { getDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { adminGateOn, isAdmin } from "./admin-gate";
import { openActs, type Act } from "@/lib/today/acts";
import { heldRfpActs } from "@/lib/shell/counts";
import { teamViewer, viewerOf, type Viewer } from "@/lib/today/viewer";
import { DEMO_ACTOR_ID, SESSION_COOKIE, signInOn } from "./actor";
import { actorName } from "./people";
import { hasSiteAccess } from "./site-gate";
import { viewingAsWriter } from "./view-as";
import { isOperator, operatorEmails, operatorOnly, operatorWho } from "./operator";

/**
 * D-089. The person behind this request, for pages, acts and routes. Server only. With sign-in
 * off it is the demo actor, as before; with it on, the session cookie's person. Once per request.
 *
 * Deny by default (D-157): nobody without credentials is anybody. A server action runs under
 * whatever path it is posted to, so one the shell bundles can be posted to an open path (/r/,
 * /welcome/, /sign-in) that the proxy lets through without the site password. Every gate below
 * starts here, so with sign-in off the request itself must carry the site password too.
 */
export const currentMe = cache(async (): Promise<Me | null> => {
  if (!signInOn()) return hasSiteAccess((await headers()).get("authorization")) ? demoMe() : null;
  return sessionPerson(getDb(), (await cookies()).get(SESSION_COOKIE)?.value);
});

function demoMe(): Me {
  const name = actorName(DEMO_ACTOR_ID);
  const row = getDb().select().from(people).where(eq(people.name, name)).get();
  return { personId: row?.person_id ?? DEMO_ACTOR_ID, actorId: DEMO_ACTOR_ID, name, email: row?.email ?? null, role: "super_admin" };
}

/**
 * The person as a page should show them: a super admin who chose "See as writer" reads as a writer
 * (navigation, landing, which controls show). Only for what a page displays. Every act still asks
 * `me()`, `writer()`, `superAdmin()` or `acting()`, which see the real role, so the view never widens or narrows what the person may record.
 */
export async function shownMe(): Promise<Me> {
  const m = await me();
  return (await viewingAsWriter(m.role)) ? { ...m, role: "writer" } : m;
}

/** For pages and read paths: the person, or the demo actor when nobody is signed in (the proxy stops that on a signed-in site). */
export async function me(): Promise<Me> {
  return (await currentMe()) ?? demoMe();
}

/**
 * Whose Today this is (D-089). With sign-in off, the team queue exactly as before. Signed in: the
 * person's own ids, their People row first (library owners are People rows), and whether they keep
 * the library and directory (a super admin), and their role, so acts they can't complete don't show.
 */
export async function myViewer(): Promise<Viewer> {
  if (!signInOn()) return teamViewer();
  const m = await shownMe();
  return viewerOf({ person_id: m.personId, actor_id: m.actorId, role: m.role });
}

/** One Today computation per request: the layout's rail count and the Today page share it. */
export const myActs = cache(async (): Promise<Act[]> => openActs(getDb(), await myViewer()));

/** D-469: one RFP's acts, for that RFP's pages, without working out every other open RFP's. */
export const myRfpActs = cache(async (rfp_id: string): Promise<Act[]> => heldRfpActs(getDb(), await myViewer(), rfp_id));

/** The actor id for reads ("my" acts, "you" labels). */
export const actorId = async () => (await me()).actorId;

export const READ_ONLY = "Your role can see this but not change it. Ask a super admin if you need to.";

/**
 * The actor id an act records. Every act that changes something asks for it, so this is where a
 * viewer's change stops, whatever act it is. It throws rather than returning a refusal because
 * acts return many shapes; the shell turns the error into a note for a viewer. Acts with a
 * result to show use `writer()` first.
 */
export async function acting(): Promise<string> {
  const m = await currentMe();
  if (!m) throw new Error("Sign in again to make this change.");
  if (!mayEdit(m.role)) throw new Error(READ_ONLY);
  return m.actorId;
}

/**
 * Why an act refused, for code that reads the refusal (Ask's confirm cards, the agent surface,
 * tests) rather than a person: `signed_out` asks for a sign-in, `read_only` is a viewer's role,
 * `super_admin` wants the super admin (or the admin password with sign-in off, D-075), `operator`
 * the platform's operator.
 */
export type RefusalCode = "signed_out" | "read_only" | "super_admin" | "operator";

/**
 * What an act returns when the person may not do it. It carries `error` and `message` both, so
 * it fits every act's result shape as is; `code` says why for code that reads it; `admin` asks
 * the client for the admin password (D-075).
 */
export interface Refusal {
  ok: false;
  code: RefusalCode;
  error: string;
  message: string;
  admin?: true;
}
const refuse = (code: RefusalCode, message: string, admin?: true): Refusal => ({ ok: false, code, error: message, message, ...(admin ? { admin } : {}) });

export type Gate = { ok: true; me: Me } | Refusal;

/** Every act that changes something: the person, if their role lets them. */
export async function writer(): Promise<Gate> {
  const m = await currentMe();
  if (!m) return refuse("signed_out", "Sign in again to make this change.");
  if (!mayEdit(m.role)) return refuse("read_only", READ_ONLY);
  return { ok: true, me: m };
}

/**
 * D-554. Who writes or is the expert on a Library item, and how often it is checked: any signed-in
 * person, viewers included, with their name on the record and an Undo. Doing the check itself stays
 * with `writer()`. `action-gates.test.ts` keeps this gate to those acts, so it does not spread.
 */
export async function keeper(): Promise<Gate> {
  const m = await currentMe();
  if (!m) return refuse("signed_out", "Sign in again to make this change.");
  return { ok: true, me: m };
}

/** Super-admin edits (People, roles, RFP details, closing, policy values, bid revisions). */
export async function superAdmin(): Promise<Gate> {
  const m = await currentMe();
  if (!m) return refuse("signed_out", "Sign in again to make this change.");
  if (!signInOn()) return (await isAdmin()) ? { ok: true, me: m } : refuse("super_admin", "Only a super admin can make this change.", true);
  if (!mayAdminister(m.role)) return refuse("super_admin", "Only a super admin can make this change.");
  return { ok: true, me: m };
}

/**
 * D-183. The platform's own controls: models, provider keys, backups, CRM write-back,
 * agent keys' lanes and wake addresses. A super admin first; then, while
 * OPERATOR_EMAILS is set, a signed-in person whose email is on it. A session is always a person,
 * so an agent's key never gets here; the agent surface asks `isOperator` with its own actor type.
 */
export async function operator(): Promise<Gate> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const list = operatorEmails();
  if (isOperator(getDb(), gate.me, { list, signedIn: signInOn() })) return gate;
  return refuse("operator", operatorOnly(operatorWho(getDb(), list ?? [])));
}

/** Whether a page shows the operator's controls: a super admin's, while the list is unset. */
export async function seesOperatorEdits(): Promise<boolean> {
  if (!(await seesSuperAdminEdits())) return false;
  const list = operatorEmails();
  if (!list) return true;
  const m = await currentMe();
  return !!m && isOperator(getDb(), m, { list, signedIn: signInOn() });
}

/** Who can change the operator's controls, in words, for the line a page shows in their place. */
export function operatorWhoCan(): string {
  const list = operatorEmails();
  return list ? operatorWho(getDb(), list) : "a super admin";
}

/**
 * Whether a page shows controls that only a super admin may use. Signed in, the role decides.
 * Signed out (demo mode), only when the admin password is set, so a shared site password alone
 * never offers them (D-090: policy values are Nikki's and Connor's to approve).
 */
export async function seesSuperAdminEdits(): Promise<boolean> {
  if (!signInOn()) return adminGateOn();
  const m = await currentMe();
  return m?.role === "super_admin" && !(await viewingAsWriter(m.role));
}

/**
 * Read acts a page posts to (⌘K, Search and ask, previews): anyone with access, viewers included.
 * A server action can be posted under an open path (/r/, /welcome/, /sign-in), so a read that
 * returns library or CRM text, or spends on a model, asks here who is reading.
 */
export async function reader(): Promise<Gate> {
  const m = await currentMe();
  if (!m) return refuse("signed_out", "Sign in again to see this.");
  return { ok: true, me: m };
}

/** Read paths a shell bundle can reach from anywhere (⌘K, the shell poll): a person with access. */
export async function canRead(authorizedBySite: boolean): Promise<boolean> {
  if (!signInOn()) return authorizedBySite;
  return (await currentMe()) !== null;
}
