import { log } from "@/lib/log/logger";
import { FUTURE_COL, FUTURE_FIELD, type ZohoRow } from "@/lib/rfp/zoho-import";
import type { CrmAdapter, CrmCheck, CrmModule, CrmNoteModule, CrmPick, CrmUpdate, CrmUpdateAnswer, CrmUser } from "./adapter";
import { emailKeyOrNull } from "@/lib/people/email";

/**
 * D-136 phase 1: the Zoho CRM adapter. A server-side Self Client connection that reads the RFP
 * module (API name RFPS_Details) and hands each record over as the row the Excel export would
 * give: Zoho's field labels are the export's column heads, so the import reads both the same way.
 *
 * Keys live in Railway variables and nowhere else: CRM_CLIENT_ID, CRM_CLIENT_SECRET and
 * CRM_REFRESH_TOKEN. CRM_ACCOUNTS_URL is for an org outside Zoho's US data center.
 *
 * Reads with GETs. D-139: `updateRfps` sets the fields the app owns on records that already exist
 * (AGENTS.md rule 8). D-180: `create` adds a record, only when a person pressed Create after
 * seeing exactly what it holds. D-179: `addNote` adds a note to an existing record the same way.
 */

export const RFP_MODULE = "RFPS_Details";
const API_VERSION = "v8";
/**
 * Zoho reads at most 50 fields a call. These are system fields the import has no use for.
 * Last Activity Time moves on every note or email, which would make a quiet record look changed.
 */
const SKIP_FIELDS = new Set(["Tag", "Unsubscribed_Mode", "Unsubscribed_Time", "Last_Activity_Time"]);
const MAX_FIELDS = 50;
/** Read whatever else is cut: without the flag, a future RFP would come in as a live one (D-266). */
const MUST_READ = new Set(["id", FUTURE_FIELD]);
/** D-138. What the sync reads from each RFP's linked deal, under the column names it keeps them as. */
const DEAL_FIELDS = [
  // D-301: the deal's owner is the deal owner. The RFP's own Deal Owner field is a multi-user
  // lookup, which the CRM leaves out of a record list, so it never reached the sync.
  ["Owner", "Deal Owner"],
  ["Stage", "Deal Stage"],
  ["Closed_Reason_Detail", "Deal Closed Reason"],
  ["Reason_for_Passing_on_Deal", "Deal Pass Reason"],
  ["Additional_Detail_on_Reason_for_Passing", "Deal Pass Detail"],
] as const;
const PER_PAGE = 200;
/** 197 records today; this stops a paging bug from reading forever. */
const MAX_PAGES = 50;
/** Refresh an access token this long before Zoho says it ends. */
const EARLY_MS = 5 * 60_000;
/** A CRM call that hasn't answered in this long has failed; the next sync tries again. */
const TIMEOUT_MS = 20_000;

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

interface Token {
  access_token: string;
  api_domain: string;
  expires_at: number;
}

interface ZohoField {
  api_name: string;
  field_label: string;
}

/** Plain words for a failed call. The response body can carry ids, so only its code is kept. */
class CrmError extends Error {}

export function zohoAdapter(opts: { env?: Env; fetch?: Fetch; now?: () => number } = {}): CrmAdapter {
  const env = opts.env ?? process.env;
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  let token: Token | null = null;
  let pending: Promise<Token> | null = null;
  let fields: ZohoField[] | null = null;

  const keys = () => ({ id: env.CRM_CLIENT_ID?.trim(), secret: env.CRM_CLIENT_SECRET?.trim(), refresh: env.CRM_REFRESH_TOKEN?.trim() });

  async function signIn(): Promise<Token> {
    const k = keys();
    if (!k.id || !k.secret || !k.refresh) throw new CrmError("The CRM connection is not set up: CRM_CLIENT_ID, CRM_CLIENT_SECRET and CRM_REFRESH_TOKEN are needed in Railway.");
    const accounts = (env.CRM_ACCOUNTS_URL?.trim() || "https://accounts.zoho.com").replace(/\/+$/, "");
    const body = new URLSearchParams({ grant_type: "refresh_token", client_id: k.id, client_secret: k.secret, refresh_token: k.refresh });
    let res: Response;
    try {
      res = await doFetch(`${accounts}/oauth/v2/token`, { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new CrmError("Could not reach the CRM's sign-in service.");
    }
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; api_domain?: string; expires_in?: number; error?: string };
    if (!res.ok || !json.access_token) {
      const code = json.error ?? `HTTP ${res.status}`;
      if (code === "invalid_client") throw new CrmError("The CRM turned down the client ID or secret (invalid_client). Check CRM_CLIENT_ID and CRM_CLIENT_SECRET in Railway.");
      if (code === "invalid_code") throw new CrmError("The CRM turned down the refresh token (invalid_code). Generate a new one and put it in CRM_REFRESH_TOKEN.");
      if (code === "Access Denied") throw new CrmError("The CRM is limiting sign-ins right now (too many token refreshes). It clears within ten minutes.");
      throw new CrmError(`The CRM's sign-in failed (${code}).`);
    }
    return { access_token: json.access_token, api_domain: (json.api_domain || "https://www.zohoapis.com").replace(/\/+$/, ""), expires_at: now() + (json.expires_in ?? 3600) * 1000 };
  }

  /** One access token per process, shared: Zoho allows ten refreshes per token in ten minutes. */
  async function access(): Promise<Token> {
    if (token && token.expires_at - EARLY_MS > now()) return token;
    pending ??= signIn().finally(() => (pending = null));
    token = await pending;
    return token;
  }

  /** One CRM call. A 401 signs in again once; other errors become a sentence. */
  async function call<T>(method: "GET" | "POST" | "PUT", path: string, body?: unknown, retried = false): Promise<T | null> {
    const t = await access();
    let res: Response;
    try {
      res = await doFetch(`${t.api_domain}/crm/${API_VERSION}${path}`, {
        method,
        headers: { Authorization: `Zoho-oauthtoken ${t.access_token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new CrmError("Could not reach the CRM.");
    }
    if (res.status === 204) return null;
    const json = (await res.json().catch(() => null)) as (T & { code?: string }) | null;
    // An ended token signs in again once; a missing permission won't be fixed by that.
    if (res.status === 401 && !retried && json?.code !== "OAUTH_SCOPE_MISMATCH") {
      token = null;
      return call<T>(method, path, body, true);
    }
    // A write the CRM refused record by record answers per record, which the caller reads.
    const perRecord = method !== "GET" && Array.isArray((json as { data?: unknown } | null)?.data);
    if (!res.ok && !perRecord) {
      const code = json?.code ?? `HTTP ${res.status}`;
      if (code === "OAUTH_SCOPE_MISMATCH") throw new CrmError("The CRM token is missing a permission this needs (OAUTH_SCOPE_MISMATCH). Generate a new refresh token with the scopes in docs/DEPLOY.md (CRM_REFRESH_TOKEN) and replace it in Railway.");
      if (code === "NO_PERMISSION") throw new CrmError("The CRM user this connection acts as is not allowed to do this (NO_PERMISSION).");
      throw new CrmError(`The CRM answered with an error (${code}).`);
    }
    return json;
  }
  const get = <T,>(path: string) => call<T>("GET", path);

  type Raw = Record<string, unknown> & { id?: string };
  const pick = (r: Raw, name: unknown, detail?: unknown): CrmPick => ({ id: String(r.id), name: zohoText(name) || "(no name)", detail: zohoText(detail) || null });
  async function list(path: string): Promise<Raw[]> {
    const json = await get<{ data?: Raw[] }>(path);
    return (json?.data ?? []).filter((r) => r.id);
  }

  /**
   * D-138. The deal each RFP links to: its stage and why it closed or was passed. Loss and win
   * reasons live on the deal, not the RFP record, so the sync reads them here instead of asking
   * anyone to copy them across. A token without Deals access leaves them out rather than failing.
   */
  async function dealsById(ids: string[]): Promise<Map<string, Record<string, unknown>>> {
    const out = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < ids.length; i += 100) {
      const q = new URLSearchParams({ ids: ids.slice(i, i + 100).join(","), fields: DEAL_FIELDS.map(([api]) => api).join(",") });
      try {
        const json = await get<{ data?: Array<Record<string, unknown>> }>(`/Deals?${q}`);
        for (const d of json?.data ?? []) out.set(String(d.id), d);
      } catch (err) {
        log.error("crm", "deals read failed", { err });
        return out;
      }
    }
    return out;
  }

  async function rfpFields(): Promise<ZohoField[]> {
    if (fields) return fields;
    const json = await get<{ fields?: Array<ZohoField & { data_type?: string }> }>(`/settings/fields?module=${RFP_MODULE}`);
    const all = (json?.fields ?? []).filter((f) => f.api_name && f.field_label && !SKIP_FIELDS.has(f.api_name) && f.data_type !== "subform");
    // The Record Id and the future-RFP flag (D-266) first, so they're always among the 50.
    all.sort((a, b) => Number(MUST_READ.has(b.api_name)) - Number(MUST_READ.has(a.api_name)));
    fields = all.slice(0, MAX_FIELDS);
    return fields;
  }

  return {
    name: "zoho",
    configured: () => Boolean(keys().id && keys().secret && keys().refresh),
    async check(): Promise<CrmCheck> {
      const org = await get<{ org?: Array<{ company_name?: string }> }>("/org");
      const me = await get<{ users?: Array<{ full_name?: string; email?: string }> }>("/users?type=CurrentUser").catch(() => null);
      const u = me?.users?.[0];
      return { org: org?.org?.[0]?.company_name ?? "the CRM", user: u?.full_name ?? u?.email ?? null };
    },
    async updateRfps(updates: readonly CrmUpdate[]): Promise<CrmUpdateAnswer[]> {
      const answers: CrmUpdateAnswer[] = [];
      for (let i = 0; i < updates.length; i += 100) {
        const batch = updates.slice(i, i + 100);
        const json = await call<{ data?: Array<{ code?: string; status?: string; message?: string; details?: { id?: string; api_name?: string } }> }>("PUT", `/${RFP_MODULE}`, {
          data: batch.map((u) => ({ id: u.id, ...u.fields })),
        });
        // Zoho answers each record in the order sent.
        batch.forEach((u, j) => {
          const a = json?.data?.[j];
          const ok = a?.code === "SUCCESS";
          answers.push(
            ok
              ? { id: u.id, ok }
              : { id: u.id, ok, message: a ? `${a.code ?? "error"}${a.details?.api_name ? ` on ${a.details.api_name}` : ""}` : "no answer", code: a?.code, field: a?.details?.api_name },
          );
        });
      }
      return answers;
    },
    async findAccounts(words: string) {
      // The CRM's word search refuses brackets and commas; a buyer's name can carry them.
      const w = words.replace(/[(),:"\\]/g, " ").replace(/\s+/g, " ").trim();
      if (w.length < 2) return [];
      const q = new URLSearchParams({ word: w, fields: "Account_Name,Billing_City,Billing_State", per_page: "8" });
      return (await list(`/Accounts/search?${q}`)).map((r) => pick(r, r.Account_Name, [zohoText(r.Billing_City), zohoText(r.Billing_State)].filter(Boolean).join(", ")));
    },
    async accountContacts(account_id: string) {
      const q = new URLSearchParams({ fields: "Full_Name,Email", per_page: "50" });
      return (await list(`/Accounts/${encodeURIComponent(account_id)}/Contacts?${q}`)).map((r) => pick(r, r.Full_Name, r.Email));
    },
    async findContacts(email: string) {
      const e = email.trim();
      if (!e.includes("@")) return [];
      const q = new URLSearchParams({ email: e, fields: "Full_Name,Email,Account_Name" });
      return (await list(`/Contacts/search?${q}`)).map((r) => pick(r, r.Full_Name, r.Account_Name));
    },
    async findRfps(name: string) {
      // Criteria values escape brackets and commas with a backslash.
      const value = name.trim().replace(/([(),\\])/g, "\\$1");
      if (!value) return [];
      const q = new URLSearchParams({ criteria: `(RFP_Name:equals:${value})`, fields: "RFP_Name,Client_Prospect_Name" });
      return (await list(`/${RFP_MODULE}/search?${q}`)).map((r) => ({ id: String(r.id), name: zohoText(r.RFP_Name), detail: (r.Client_Prospect_Name as { id?: string } | null)?.id ?? null }));
    },
    async users(): Promise<CrmUser[]> {
      const json = await get<{ users?: Array<{ id?: string; full_name?: string; email?: string }> }>("/users?type=ActiveUsers&per_page=200");
      return (json?.users ?? []).filter((u) => u.id).map((u) => ({ id: String(u.id), name: u.full_name ?? u.email ?? "", email: emailKeyOrNull(u.email) }));
    },
    async create(module: CrmModule, fields: Record<string, unknown>) {
      const json = await call<{ data?: Array<{ code?: string; message?: string; details?: { id?: string; api_name?: string } }> }>("POST", `/${module}`, { data: [fields] });
      const a = json?.data?.[0];
      if (a?.code === "SUCCESS" && a.details?.id) return { ok: true as const, id: String(a.details.id) };
      return { ok: false as const, message: a ? `${a.code ?? "error"}${a.details?.api_name ? ` on ${a.details.api_name}` : ""}` : "no answer" };
    },
    async addNote(module: CrmNoteModule, record_id: string, note: { title: string; body: string }) {
      const json = await call<{ data?: Array<{ code?: string; details?: { id?: string; api_name?: string } }> }>("POST", `/${module}/${encodeURIComponent(record_id)}/Notes`, {
        data: [{ Note_Title: note.title, Note_Content: note.body }],
      });
      const a = json?.data?.[0];
      if (a?.code === "SUCCESS" && a.details?.id) return { ok: true as const, id: String(a.details.id) };
      return { ok: false as const, message: a ? `${a.code ?? "error"}${a.details?.api_name ? ` on ${a.details.api_name}` : ""}` : "no answer" };
    },
    async rfpRecordGone(record_id) {
      // A record the CRM doesn't hold answers 204 with no body (`call` gives null); any error throws.
      const json = await get<{ data?: Array<{ id?: unknown }> }>(`/${RFP_MODULE}/${encodeURIComponent(record_id)}`);
      return json === null;
    },
    async readRfps() {
      const f = await rfpFields();
      if (!f.some((x) => x.api_name === "id")) throw new CrmError("The CRM's RFP module did not list its Record Id field.");
      const list = f.map((x) => x.api_name).join(",");
      const records: Array<Record<string, unknown>> = [];
      let page_token: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const q = new URLSearchParams({ fields: list, per_page: String(PER_PAGE), sort_by: "id", sort_order: "asc" });
        if (page_token) q.set("page_token", page_token);
        const json = await get<{ data?: Array<Record<string, unknown>>; info?: { more_records?: boolean; next_page_token?: string | null } }>(`/${RFP_MODULE}?${q}`);
        records.push(...(json?.data ?? []));
        if (!json?.info?.more_records || !json.info.next_page_token) break;
        page_token = json.info.next_page_token;
      }
      const dealIds = [...new Set(records.map((r) => (r.Deal as { id?: string } | null)?.id).filter((id): id is string => Boolean(id)))];
      const deals = dealIds.length ? await dealsById(dealIds) : new Map<string, Record<string, unknown>>();
      const rows = records.map((r, i) => {
        const row = zohoRecordToRow(r, f, i + 1);
        const deal = deals.get(String((r.Deal as { id?: string } | null)?.id ?? ""));
        if (deal) Object.assign(row.cells, zohoRecordToRow(deal, DEAL_FIELDS.map(([api_name, field_label]) => ({ api_name, field_label })), 0).cells);
        // D-266: the import reads the flag by its label; a renamed label still gives it the value.
        const future = zohoText(r[FUTURE_FIELD]);
        if (future) row.cells[FUTURE_COL] = future;
        return row;
      });
      const labels = f.map((x) => x.field_label);
      if (f.some((x) => x.api_name === FUTURE_FIELD) && !labels.includes(FUTURE_COL)) labels.push(FUTURE_COL);
      return { rows, headers: [...labels, ...(deals.size ? DEAL_FIELDS.map(([, label]) => label) : [])] };
    },
  };
}

/**
 * One API record as an export row: each field under its label, as text. Lookups and users give
 * their name, a checkbox is Yes or No, lists join with ", ", and an empty value is left out, as
 * in the export. So a record that hasn't changed since the last import or sync reads as unchanged.
 * Fields go in field order, so the same record gives the same row every time.
 */
export function zohoRecordToRow(record: Record<string, unknown>, fields: readonly ZohoField[], line: number): ZohoRow {
  const cells: Record<string, string> = {};
  for (const f of fields) {
    const text = zohoText(record[f.api_name]);
    if (text) cells[f.field_label] = text;
  }
  return { cells, line };
}

export function zohoText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v.trim();
  if (typeof v === "number") return String(v);
  // The export writes a checkbox as Yes or No.
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (Array.isArray(v)) return v.map(zohoText).filter(Boolean).join(", ");
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.name === "string") return o.name.trim();
    if (typeof o.full_name === "string") return o.full_name.trim();
    // A multi-user lookup row: { Deal_Owner: { name, id }, id }.
    for (const inner of Object.values(o)) if (inner && typeof inner === "object" && typeof (inner as { name?: unknown }).name === "string") return zohoText(inner);
  }
  return "";
}

let shared: CrmAdapter | null = null;
/** The site's one CRM connection, so the access token is shared by every read. */
export function crm(): CrmAdapter {
  shared ??= zohoAdapter();
  return shared;
}
