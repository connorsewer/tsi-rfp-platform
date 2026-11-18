/**
 * D-551: the registry Certifications row the decision record replaced, as the live registry file holds it, so
 * fact-delete.spec.ts can delete a replaced row. The UI fixture's registry has no such row; this adds one beside the others.
 * The compliance check reads the decision record first, so no answer reads differently. Nothing calls a model.
 */
import { openDb } from "@/lib/domain/db";
import { facts_registry } from "@/lib/domain/schema";

const db = openDb(process.env.DATABASE_PATH!);
db.insert(facts_registry)
  .values({ fact_id: "certifications", label: "Certifications", value_text: "SOC 2 Type II, HITRUST, FISMA, NIST CSF 2.0, PCI DSS 4.0, ISO 27001, HIPAA", value_number: null, unit: null, source: "registry", governance: "external-safe", as_of: null, note: null })
  .onConflictDoNothing()
  .run();
