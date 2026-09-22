/**
 * Spike (plan §5d): does TypeSafe Jev's citation check give sensible verdicts on real TSI answers?
 * Run: npx tsx src/lib/ai-gateway/spike/citation-check.ts
 * Key: TYPESAFE_API_KEY from .env (loaded, never printed). TypeSafe only; no LLM calls.
 * Answers: Saskatchewan RFP 26-26 Appendix E (TSI Canada's submitted responses).
 * Sources: library doc entries (Responsive export), excerpts trimmed to ~700 chars.
 */
import { TypeSafeClient, choice, noul } from "@typesafe-ai/sdk";

process.loadEnvFile(".env");
const client = new TypeSafeClient({ timeout: 30_000 }); // reads TYPESAFE_API_KEY from env

const SOURCES = {
  lic: "nally founded in 1964, on December 16, 2021 (formerly known as EOS Canada Inc.) the company rebranded to Transworld Systems Canada Inc. The sole shareholder of Transworld Systems Canada Inc. is Transworld Systems Canada Acquisition, Inc., which is 100% owned by Transworld Systems Inc. TSI Canada is licensed and bonded as a collection agency in all provinces and territories in Canada. TSI Canada provides all services (oral and written) in both Canadian official languages (English and French) in accordance with Canada\u2019s Official Languages Act. This includes the Receptionists, Agents, and Trace Officers capable of working in each official language. TSI Canada has the flexibility to provide [Cli",
  founded_us: "erstands, and agrees to comply with the above requirement. CORPORATE OVERVIEW Transworld Systems Inc. (TSI) is a leading global provider of analytics-driven accounts receivable management, debt collection, healthcare revenue cycle, loan servicing solutions and business process outsourcing services. Founded in 1970, TSI draws from over 50 years of experience across all industries. Headquartered in Fort Washington, Pennsylvania, and with an executive office in Lake Forest, Illinois, TSI operates a network of 20 global locations, supporting clients worldwide. Our portfolio contains more than $19 ",
  emp_us: "TSI Offices TSI operates a network of 20 wholly-owned global locations (including 14 US based offices listed below) with more than 10,000 employees and is licensed (as required) to do business in all 50 states.",
  rbac: "t policy Badge access, locking devices, keypads, cameras, security lighting, alarm systems, and 24-hour guard services Retention of an outside risk management firm for IT security services and 24x7x365 managed security services responsible for centralizing and managing physical and logical controls Least-privilege user access based upon job function Centralized security patch management standards/processes and security hardening specifications Enterprise-wide intrusion detection and prevention system; perimeter security, redundant border routers, and firewalls Vulnerability alert tracking and response Encryption of data at rest and in transit Trend Micro and SentinelOne to detect abnormal ac",
  mfa: "mber one machine learning appliance that monitors network traffic behavior patterns and alerts on any traffic anomaly. Password RestrictionsUser passwords must meet minimum length requirements, complexity rules and be changed every 30 days. 2-Factor AuthenticationTSI uses Entrust Identity Guard for two-factor authentication for remote users. In addition to a password, users must supply a PIN and input codes from their grid card. Vulnerability AssessmentsTSI uses Tenable to perform monthly vulnerability scans. Remediation of discovered vulnerabilities is triage based on CVSS scores. Following are the key tools TSI uses to protect taxpayer data from internal threats. Access RestrictionsOnly us",
} as const;

type Pair = { id: string; answer: string; claim: string; source: keyof typeof SOURCES; expect: "supports" | "contradicts" | "says_nothing" | "arguable" };
const PAIRS: Pair[] = [
  { id: "1a", answer: "Mandatory F4", claim: "TSI Canada is licensed and bonded as a collection agency in all Canadian provinces and territories.", source: "lic", expect: "supports" },
  { id: "1b", answer: "Mandatory F4", claim: "TSI Canada is licensed and bonded as a collection agency in all Canadian provinces and territories.", source: "emp_us", expect: "says_nothing" },
  { id: "1c", answer: "Mandatory F4", claim: "TSI Canada's operations date to 1964.", source: "lic", expect: "supports" },
  { id: "1d", answer: "Mandatory F4", claim: "TSI Canada's operations date to 1964.", source: "founded_us", expect: "arguable" },
  { id: "2a", answer: "Mandatory F5", claim: "TSI Canada is licensed for debt collection in all jurisdictions in Canada.", source: "lic", expect: "supports" },
  { id: "3a", answer: "Experience E4", claim: "TSI Canada employs approximately 190 people across Toronto and Montreal.", source: "emp_us", expect: "arguable" },
  { id: "3b", answer: "Experience E4", claim: "TSI Canada employs approximately 190 people across Toronto and Montreal.", source: "lic", expect: "says_nothing" },
  { id: "3c", answer: "Experience E4", claim: "TSI Canada has been operating since 1964.", source: "lic", expect: "supports" },
  { id: "4a", answer: "Privacy F4", claim: "User access follows least-privilege and need-to-know principles.", source: "rbac", expect: "supports" },
  { id: "4b", answer: "Privacy F4", claim: "User entitlements are reviewed regularly.", source: "rbac", expect: "says_nothing" },
  { id: "4c", answer: "Privacy F4", claim: "Data is encrypted at rest and in transit.", source: "rbac", expect: "supports" },
  { id: "5a", answer: "Privacy F5", claim: "Multi-factor authentication is enforced for users accessing systems that contain client data.", source: "mfa", expect: "arguable" },
  { id: "5b", answer: "Privacy F5", claim: "Client Access Web sends one-time MFA codes by email or SMS.", source: "mfa", expect: "says_nothing" },
  { id: "5c", answer: "Privacy F5", claim: "TSI uses Microsoft Authenticator for multi-factor authentication.", source: "mfa", expect: "contradicts" },
  { id: "5d", answer: "Privacy F5", claim: "Passwords must be changed every 30 days.", source: "mfa", expect: "supports" },
];

const relation = choice("How does the source passage relate to the claim?", {
  supports: "The passage states the claim or directly implies that it is true",
  contradicts: "The passage states the opposite of the claim or implies it is false",
  says_nothing: "The passage does not address what the claim asserts, either way",
});
const supportsNoul = noul("Does the source passage support the claim?");

async function main() {
  const rows: Array<Record<string, unknown>> = [];
  let inTok = 0, outTok = 0;
  for (const p of PAIRS) {
    const state = { claim: p.claim, source_passage: SOURCES[p.source] };
    const t0 = performance.now();
    const res = await client.systemOne({ state, questions: { relation, supports: supportsNoul } });
    const ms = Math.round(performance.now() - t0);
    inTok += res.usage.input_tokens; outTok += res.usage.output_tokens;
    const r = res.answers.relation; const n = res.answers.supports;
    const probs = Object.entries(r.probabilities).map(([k, v]) => `${k}=${v.toFixed(2)}`).join(" ");
    const verdict = p.expect === "arguable" ? "arguable" : r.choice === p.expect ? "right" : "wrong";
    rows.push({ id: p.id, answer: p.answer, source: p.source, expect: p.expect, choice: r.choice, conf: r.confidence.toFixed(2), probs, noul: n.noul.toFixed(2), ms, verdict, model: res.model });
    console.log(`${p.id} ${p.answer.padEnd(14)} ${p.source.padEnd(10)} expect=${p.expect.padEnd(12)} got=${r.choice.padEnd(12)} conf=${r.confidence.toFixed(2)} noul=${n.noul.toFixed(2)} ${ms}ms ${verdict}  [${probs}]`);
  }
  const lat = rows.map((r) => r.ms as number).sort((a, b) => a - b);
  const right = rows.filter((r) => r.verdict === "right").length, scored = rows.filter((r) => r.verdict !== "arguable").length;
  console.log(`\nmodel=${rows[0]?.model} calls=${rows.length} right=${right}/${scored} (plus ${rows.length - scored} arguable) median_ms=${lat[Math.floor(lat.length / 2)]} max_ms=${lat[lat.length - 1]} tokens in=${inTok} out=${outTok}`);
  console.log("\nJSON:" + JSON.stringify(rows));
}
main().catch((e) => { console.error("SPIKE FAILED:", e?.name, e?.status ?? "", String(e?.message ?? e).slice(0, 400)); process.exit(1); });
