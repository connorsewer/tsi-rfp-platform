/**
 * D-551: registry rows the decision records replaced, as on live, so fact-delete.spec.ts and the shots can delete a
 * replaced row. HITRUST is left out of the Certifications row: TSI has none, and a shot must never show it. The UI fixture's registry has no such row; this adds one beside the others.
 * The compliance check reads the decision record first, so no answer reads differently. Nothing calls a model.
 */
import { openDb } from "@/lib/domain/db";
import { facts_registry } from "@/lib/domain/schema";

const db = openDb(process.env.DATABASE_PATH!);
db.insert(facts_registry)
  .values([
    { fact_id: "certifications", label: "Certifications", value_text: "SOC 2 Type II, FISMA, NIST CSF 2.0, PCI DSS 4.0, ISO 27001, HIPAA", value_number: null, unit: null, source: "registry", governance: "external-safe", as_of: null, note: null },
    { fact_id: "company-headcount", label: "Company headcount", value_text: "4,900", value_number: 4900, unit: null, source: "registry", governance: "verified", as_of: null, note: null },
  ])
  .onConflictDoNothing()
  .run();
