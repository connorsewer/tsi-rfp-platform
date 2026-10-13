/**
 * The narrow-pane check (narrow.spec.ts) needs the data that breaks layouts, which the UI fixture's
 * three RFPs don't have: names a buyer actually writes, deadlines in the next few weeks on the
 * buyer's own clock with the longest zone names there are, a person with a long name. Added beside
 * the fixture's rows, never over them, so no other spec sees its RFPs change. Deadlines are counted
 * from today, so the Insights "due in the next 30 days" table always has these rows.
 */
import { openDb } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";

const db = openDb(process.env.DATABASE_PATH!);
const day = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * day).toISOString();

const rfps: (typeof rfp_opportunities.$inferInsert)[] = [
  {
    rfp_name: "Commonwealth of Massachusetts Executive Office of Health and Human Services Third-Party Liability Recovery and Cost Avoidance Services",
    issuer_name: "Commonwealth of Massachusetts Executive Office of Health and Human Services",
    solicitation_number: "RFR EHS-2026-TPL-0000000280-AMENDMENT-3",
    lifecycle_state: "owner_review",
    submission_deadline: at(3),
    submission_timezone: "America/Los_Angeles",
  },
  {
    rfp_name: "WR Berkley - Enterprise Collections and Recovery Services for Commercial Lines",
    issuer_name: "W. R. Berkley Corporation",
    lifecycle_state: "drafting",
    submission_deadline: at(7),
    submission_timezone: "America/Argentina/ComodRivadavia",
  },
  {
    rfp_name: "FAU College of Medicine - Medical Billing, Coding and Accounts Receivable Management",
    issuer_name: "Florida Atlantic University Board of Trustees",
    lifecycle_state: "planning",
    submission_deadline: at(21),
    submission_timezone: "America/Indiana/Indianapolis",
  },
  {
    rfp_name: "Tertiary Debt Collection Services for Delinquent Accounts Receivable",
    issuer_name: "New York City Department of Finance",
    lifecycle_state: "package_ready",
    submission_deadline: at(14),
    submission_timezone: "America/North_Dakota/New_Salem",
  },
];
db.insert(rfp_opportunities).values(rfps).run();
db.insert(people).values({ name: "Maximiliana Featherstonehaugh-Worthington", email: "maximiliana.featherstonehaugh-worthington@example.com", title: "Senior Director, Revenue Cycle Operations and Compliance" }).run();
