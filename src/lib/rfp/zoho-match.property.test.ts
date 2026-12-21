import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { planZohoImport, type ZohoRow } from "./zoho-import";

/**
 * Two buyers can use the same solicitation number ("RFP 26-26"). A CRM record links to an RFP in the app by
 * that number only when the buyers are the same, and one RFP in the app takes at most one CRM record.
 * The buyers below share no distinctive word, so "same buyer" here means the same name.
 */

const ISSUERS = ["Harbor County", "Ridge Insurance", "Prairie College", "Lakeview Health", "Pine State University"];
const NUMBERS = ["26-26", "RFP-101", "2031-7"];

const app = fc.array(fc.record({ issuer: fc.constantFrom(...ISSUERS), number: fc.constantFrom(...NUMBERS) }), { minLength: 1, maxLength: 6 });
const crm = fc.array(fc.record({ issuer: fc.constantFrom(...ISSUERS), number: fc.constantFrom(...NUMBERS) }), { minLength: 1, maxLength: 8 });

/** Each generated case opens its own database; it is closed when the case ends. */
const open: Db[] = [];
const fresh = () => {
  const db = openDb(":memory:");
  open.push(db);
  return db;
};
const closeAll = () => {
  for (const db of open.splice(0)) db.$client.close();
};

describe("CRM import matching, for any set of records", () => {
  it("links by solicitation number only within one buyer, and never links two records to one RFP", () => {
    fc.assert(
      fc.property(app, crm, (apps, records) => {
        const db = fresh();
        // Closed RFPs: only the number can link them, never the started-here suggestion.
        const issuerOf = new Map(
          apps.map((a, i) => {
            const r = db.insert(rfp_opportunities).values({ rfp_name: `App bid ${i}`, issuer_name: a.issuer, solicitation_number: a.number, lifecycle_state: "lost_closed" }).returning().get();
            return [r.rfp_id, a.issuer] as const;
          }),
        );
        const rows: ZohoRow[] = records.map((r, i) => ({
          line: i + 2,
          cells: { "Record Id": `9${i}`, "RFP Name": `CRM bid ${i}`, "Client / Prospect Name": r.issuer, "RFP Number (Client ID)": r.number, Status: "Submitted", "Disposition (Won / Lost)": "Lost" },
        }));
        const linked = planZohoImport(db, rows).rows.filter((r) => r.rfp_id && issuerOf.has(r.rfp_id));
        for (const r of linked) expect(issuerOf.get(r.rfp_id!), `${r.issuer} linked to another buyer's RFP`).toBe(r.issuer);
        const ids = linked.map((r) => r.rfp_id);
        expect(new Set(ids).size, "two CRM records took one RFP").toBe(ids.length);
      }).afterEach(closeAll),
      { numRuns: 200 },
    );
  }, 60_000);
});
