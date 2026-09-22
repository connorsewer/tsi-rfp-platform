# RFX content source recon — 2026-09-22

Read-only recon for the `retrieve` module (plan §5c). Facts and samples only. Method note: the 524K-word Library doc was too large for `mammoth` to convert in-process on this machine (Node OOM'd at ~2GB heap trying `extractRawText` — see "Method" under source 1). Structure below was extracted instead by unzipping the `.docx` and parsing `word/document.xml` directly with `lxml.etree.iterparse` (streaming, low memory), which is more reliable for entry boundaries anyway since it preserves paragraph styles. Responsive `.xlsx` files were read with `openpyxl` in `read_only` streaming mode.

---

## 1. Library doc (`Library Content Used 3X times used after 7-1-25.docx`)

**Method:** `mammoth.extractRawText()` on the full 13.6MB / 64.7MB-XML document exhausted Node's heap (`--max-old-space-size` default) and crashed. Instead: `unzip`'d the `.docx`, parsed `word/document.xml` with `lxml.etree.iterparse`, walking direct children of `<w:body>` (paragraphs and tables), reconstructing document order. Scripts and the extracted `body_children.json` are in the scratchpad (`docx_extract/`), not committed.

**Facts**

- Word count: **519,360 words** total (paragraph text + all table cell text, which is how `mammoth`/most raw-text extractors would count it — close to the ~524,000 figure given). Of that, **370,211 words** is narrative paragraph text only (questions + answer bodies); the remaining ~149K words live inside the per-entry metadata tables (mostly the `Tags` field, which can be long).
- Paragraph count: **82,196** total `<w:p>` elements anywhere in the document; **16,219** are direct children of `<w:body>` (i.e., not sitting inside a table cell). **65,971** paragraphs are nested inside table cells (metadata tables + a few in-answer tables).
- Tables: **1,011** `<w:tbl>` elements total; **1,006** are top-level (direct body children). Of those, exactly **821** are the fixed 36-row per-entry metadata table (100% consistency — every "Question" paragraph is immediately followed by one, no exceptions). The other ~185 top-level tables are content tables embedded inside answer bodies (org charts, comparison tables, report lists, etc. — see the "Last entry" sample below, which has two such tables).
- Heading levels present (Word paragraph styles, counts are document-wide, any nesting): `Title` (2), `Heading2` (5), `Heading3` (31), `Heading4` (44), `Section` (2), `TOCHeading` (1), `Contactinfo` (2). These are **not** entry delimiters — they're occasional sub-section headers used *inside* long answers to organize content (e.g., "Security Certifications" / "Data Classification" inside a security-questionnaire answer). Sample heading text: H2 = "THE [CLIENTNAME]'S TEAM", "Call Center Services"; H3 = "Security Certifications", "Authentication Authorization & Access Control"; H4 = "ISO Alignment", "SOC 2 Type 1 and Type 2".
- **How an entry is delimited:** a custom Word paragraph style named **`Question`** (821 occurrences, one per entry, zero empty), immediately followed by a **36-row two-column metadata table** (also 100% consistent — every single Question paragraph has exactly one), then a blank paragraph, then a paragraph in the custom style **`AnswerHeader`** whose text is literally the word "Response" (822 occurrences — one extra, a stray empty `AnswerHeader` paragraph near the document's title block before any real content starts, not a real entry), then the answer body as a run of unstyled ("Normal") paragraphs until the next `Question` paragraph.
- **Per-entry metadata (all 36 rows, same schema every time — verbatim row labels from entry 1):** `Question Id`, `Question Url`, `Project Name`, `Section Name`, `Attached Files`, `Tags`, `Owners`, `Collections`, `Alternate Questions`, `Star Rating`, `Flag`, `Last Updated By (Cannot update)`, `Last Updated Date (Cannot update)`, `Last Used Date`, `Created Date`, `Current Process State (Cannot update)`, `Created By (Cannot update)`, `View Privacy`, `Edit Privacy`, `Next Review Date`, `Review Process`, `Review Sequence(...)`, `Last Reviewed Date`, `Follow-up Review Date 1-4`, `Language`, `Used Count`, `Used in Projects`, `Alert Text`, `Related To`, `Standard Response`, `Status`, `Question name of the related content`, `Subscribed To Flag (Yes/No)`. This is clearly a raw Responsive-platform export table pasted per entry — **`Question Id` is the join key back to the Responsive export** (confirmed in §5 below: 20/20 sampled entries matched by this exact ID). `Owners` and `Attached Files` were empty on every entry inspected; `Used Count`, `Last Used Date`, `Star Rating`, `Status`, `Collections`, `Tags` were populated.
- Tables (structural): the 821 metadata tables plus ~185 in-answer content tables (comparison grids, reporting lists). Images: **109** `<a:blip>` image references / **113** `<w:drawing>` elements — embedded logos, flowcharts, and org charts inside some answer bodies (visible as empty paragraphs in the text extraction where the drawing anchor sits, e.g. the "FLOWCHART OF PROPOSED COLLECTION PROCESS" paragraph in the last sample below).
- Estimated entry count: **821** (exact — matches the `Question` paragraph-style count precisely, with a clean 1:1 metadata-table pairing).
- Irregularities found: **none at the entry-boundary level** — every Question paragraph has non-empty text and is followed by exactly one well-formed 36-row metadata table. The only anomaly is one orphan `AnswerHeader` paragraph (empty text) sitting in the document's title/cover block before entry 1 — trivial to skip (it precedes the first `Question` paragraph). Answer bodies vary hugely in length (one line to 100+ paragraphs with embedded sub-tables and images), so a parser should treat "answer body" as "everything between this Question's AnswerHeader and the next Question paragraph," not assume a fixed shape.

**How to split it:** iterate top-level body children in order; on a `Question`-style paragraph, start a new record, consume the immediately-following table as the 36-field metadata block (keyed by column 1), skip to the `AnswerHeader` paragraph, then collect all paragraphs/tables until the next `Question`-style paragraph as the answer body (concatenate paragraph text; note embedded tables/images separately since they won't round-trip to plain text). `Question Id` from the metadata table is the natural primary key.

**Samples**

First entry (index 0):
```
[P:Question] What is your company address?
[TABLE 36 rows] Question Id=64e4eeefe4d01b3ec78e0ce0 | Tags=headquarterslocationsofficefacility |
  Owners=(empty) | Collections=TSI Company Info | Star Rating=5 | Last Used Date=2026-07-13 |
  Used Count=295 | Status=ACTIVE
[P:Normal] (blank)
[P:AnswerHeader] Response
[P:Normal] Principal Address:  500 Virginia Drive, Suite 514, Fort Washington, PA 19034
  Notices Address:  150 N. Field Drive, Suite 200, Lake Forest, IL 60045
```

Middle entry (index 410 of 821):
```
[P:Question] Completeness: This section addresses broad scope and key operational, technical
  and management features that VetVantage will employ to assure achievement of PWS objectives...
[TABLE 36 rows] Question Id=661fe95b66a5dc79b6f61ea2 | Tags=(empty) | Collections=VetVantage |
  Star Rating=3 | Last Used Date=2025-08-13 | Used Count=8 | Status=ACTIVE
[P:Normal] (blank)
[P:AnswerHeader] Response
[P:Normal] Call Counseling Compliance and Borrower Satisfaction
[P:Normal] The [ClientName] HL contract requires each member of the contract staff to
  demonstrate consistent 'high touch' service recovery skills...
  [... ~9 more Normal paragraphs, no tables/images in this particular entry]
```

Last entry (index 820 of 821 — one of the longest in the doc):
```
[P:Question] General - Please provide an overview of your collections workflow from when your
  company is first assigned an account to closing out the account. Please also include your
  payment options offered to the debtors.
[TABLE 36 rows] Question Id=651706a5115cbe123eae198f | Tags=FACS Collection Platform;Account
  Crosscheck;Approach to Collection of Delinquent Debt;... | Collections=TSI ARM | Star Rating=0 |
  Last Used Date=2026-06-04 | Used Count=117 | Status=ACTIVE
[P:Normal] (blank)
[P:AnswerHeader] Response
[P:Normal] COLLECTION APPROACH
[P:Normal] Approach to Collection of Delinquent Debt
[P:Normal] TSI's collection methodology consists of a combination of our best practices...
  [... 100+ more Normal paragraphs, includes a 12-row and a 7-row in-answer table, and two
   image anchors ("FLOWCHART OF PROPOSED COLLECTION PROCESS", "FACS Collection Platform")
   rendering as adjacent empty paragraphs since blips carry no <w:t> text]
```

---

## 2. Responsive export (`.../knowledge/kb/data/raw/responsive_entries_2026-06-17/`)

**Facts**

- Files: three `.xlsx` files, one sheet each named `Answer Library`, plus a `TSI_Knowledge_Corpus_Blueprint_v1.md` planning doc (not data).
  - `Responsive entries - 1 of 3 (6.17.26).xlsx` — 19,773,862 bytes — 1,581 rows incl. header (1,580 data rows)
  - `Responsive entries - 2 of 3 (6.17.26).xlsx` — 28,037,733 bytes — 632 rows incl. header (631 data rows)
  - `Responsive entries - 3 of 3 (6.17.26).xlsx` — 8,864,393 bytes — 1,154 rows incl. header (1,153 data rows)
  - **Total: 3,364 data rows** across the three files. (Matches the KB's own build stat of "Corpus records: 3,342" closely — the small gap is expected: dedup/filtering during the KB build.)
- Format: `.xlsx`, single sheet, 8 columns. **Column order is not consistent across files** — file 1's header is `ID, Question, Alternate Questions, Answer_Response, Tags, Used Count (Cannot update), Last Used Date, Created Date`; files 2 and 3 use `ID, Question, Alternate Questions, Answer_Response, Created Date, Last Used Date, Tags, Used Count (Cannot update)`. **A parser must read by header name per file, never by fixed column index.**
- Exact column headers (union): `ID`, `Question`, `Alternate Questions`, `Answer_Response`, `Tags`, `Used Count (Cannot update)`, `Last Used Date`, `Created Date`. There is **no Owner, Collection, LOB, or Status column** in this export — those fields exist in the docx's 36-row per-entry metadata table (source 1) but were not included in this xlsx export. `ID` in this file is the same value as `Question Id` in the docx metadata table (confirmed in §5).
- Column mapping: question → `Question`; answer → `Answer_Response`; usage count → `Used Count (Cannot update)`; last-used date → `Last Used Date`; tags → `Tags`; there is no owner/collection/LOB/status column in this export.
- `Used Count (Cannot update)` distribution (3,364 rows): min **0**, median **0**, max **294**. Rows with count ≥ 3: **826 of 3,364 (24.6%)**. Rows with count = 0: **1,864 of 3,364 (55.4%)** — over half the library has never been reused, consistent with the doc-filename's "used 3x times... after 7-1-25" filter being applied to a *different*, smaller export (the 821-entry Library doc), not to this full 3,364-row Responsive dump.
- `Last Used Date` range: **2025-06-02** to **2026-06-15** (string min/max on ISO-formatted dates as stored).
- Empty `Answer_Response`: **22 of 3,364 rows (0.65%)**.
- HTML in answers: **none detected** — a scan for `<p`, `<div`, `<span`, `<br`, `<table`, `<ul`, `<li`, `<strong`, `<b`, `<em` tags found zero matches across all 3,364 answers. Answers are plain text with literal newlines, consistent with the docx's plain-paragraph answer bodies.

**How to split it:** one row = one Q&A record already (no further splitting needed); `ID` is the primary key and is shared with the docx's `Question Id`, so the two sources can be merged/deduped on that field rather than re-derived from question text.

**Samples (file 1, first 5 rows, fields truncated to 300 chars)**

Row 1 — ID `6532a22a2290f06faeefed9a`
- Question: "Government - Detailed documentation of the Proposer's qualifications and experience related to the scope of work required by this RFP"
- Alternate Questions: "Please provide details on TSI's qualifications and experience."
- Answer_Response: "The TSI Advantage \nTSI is uniquely qualified to best serve the collection needs of the [ClientName]... [truncated]"
- Tags: (empty) · Used Count: 13 · Last Used Date: 2026-05-26 · Created Date: 2023-10-20

Row 2 — ID `64e4eee7e4d01b3ec78e0a74`
- Question: "General - Data Transfer / Integration Capabilities. • Please describe your ability to integrate with into complicated technology environments... [truncated]"
- Answer_Response: "Data Transfer / Integration Capabilities\nTSI has the ability to interface to virtually every major system/application... [truncated]"
- Tags: "data transfer;api" · Used Count: 74 · Last Used Date: 2026-05-19 · Created Date: 2023-08-22

Row 3 — ID `64e4eee5e4d01b3ec78e09db`
- Question: "Higher Education - The Agency will utilize letter techniques, telephone contacts, skip-tracing and credit bureau tracing while determining the best course of action to resolve the debt..."
- Alternate Questions: (empty)
- Tags: "credit bureau reporting;lettering;account scoring;crosscheck;FACS;skip tracing;account receipt;account scrubbing" · Used Count: 64 · Last Used Date: 2026-06-04 · Created Date: 2023-08-22

Row 4 — ID `65490a97df72170e89e0ed8f`
- Question: "General - Debt Collection State Licenses"
- Alternate Questions: "Please confirm TSI's Debt Collection State Licenses / Is your company licensed to operate as a collection agency in all 50 states?"
- Tags: "state licenses;collection licenses" · Used Count: 65 · Last Used Date: 2026-05-29 · Created Date: 2023-11-06

Row 5 — ID `64e4f2eee4d01b3ec78e21d2`
- Question: "Present a summary and complete discussion of your proposed approach to completing the Work described in the SOW."
- Tags: "Call Center approach" · Used Count: 43 · Last Used Date: 2026-06-11 · Created Date: 2023-08-22

---

## 3. KB wiki (`.../knowledge/kb/wiki/current/`)

Note: `current` is a **symlink** to `tsi_llm_wiki_2026-06-17/` — `find`/tooling that doesn't follow symlinks on the path itself (e.g. plain `find "$DIR"` on some `find` builds) silently returns zero results; use `find -L`.

**Facts**

- Article count: **157** content articles (matches the wiki's own `index.md` build stat: "Wiki articles: 157"; also matches the domain-folder sum). 18 domain folders (`00-corpus-governance` through `17-marketing-operations`), plus top-level `CLAUDE.md`, `index.md`, `article_manifest.json`, `build_verification.md`, `log.md`, `validation_report.md` (not articles). Per-domain counts range from 4 (`15-proof-case-studies-references`) to 14 (`04-healthcare-rcm`).
- Front-matter fields present, and how often (out of 157 articles): `article_id` 157, `title` 157, `domain` 157, `lob` 157, `article_type` 157, `governance` 157, `proof_status` 157, `sources` 157, `owner` 157, `generated_at` 157 (all 100%); `audience` 155, `source_record_ids` 154, `verifier` 155, `last_verified` 155, `related` 155, `keywords` 155 (all ~98.7% — the 2-3 exceptions are meta/governance-schema articles that don't cite source records).
- Trust-related fields are named **`governance`** and **`proof_status`** (not "trust status" literally — the `retrieve` module's "trust status" concept should map to these two).
  - `governance` value set (156 real articles, excluding 1 schema-doc example): `needs-verification` 119 (76%), `internal-only` 35 (22%), `external-safe` 3 (2%). No article is currently `external-approved` or `gated-COI` in this snapshot.
  - `proof_status` value set: `directional` 152 (97%), `verified` 5 (3%).
  - `lob` value set: `Cross-LOB` 76, `Corporate` 24, `Healthcare-RCM` 14, `ARM` 12, `DebtNext` 11, `CX-BPO` 11, `Loan-Servicing` 9.
  - `article_type` value set: `overview` 62, `technology` 34, `proof` 16, `regulatory` 14, `competitor` 10, `capability` 9, `persona` 7, `process` 2, `market` 2, `disambiguation` 1.
- `index.md` structure: an H1 title, a "How To Use This Wiki" section (pointing at `CLAUDE.md` and the canonical-facts registry), a "Build Stats" block (`Corpus records: 3,342`; `Retrieval chunks: 3,517`; `Wiki articles: 157`; `Generated: 2026-06-17`), then an H3-per-domain (`### 00 - Corpus governance...` etc.) list of Obsidian-style `[[relative/path.md|Title]]` wikilinks to every article in that domain, in numeric order.
- Average body length: **1,101 words / 8,743 characters** per article (across all 157 files, front matter included in the char count).
- Sample full front matter (`03-arm/03-2-service-lines.md`):
```yaml
---
article_id: "03-arm-service-lines-001"
title: "Service lines"
domain: "03-arm"
lob: "ARM"
article_type: "capability"
audience: []
governance: "needs-verification"
proof_status: "directional"
sources: ["proposal_corpus_2026-06-17", "TSI_Knowledge_Corpus_Blueprint_v1"]
source_record_ids: ["6509ff51f8674b60e286433c", "64e4eee5e4d01b3ec78e09db", "651706a5115cbe123eae198f", "690a6ff6191f146822ff4acd", "6509ff46f8674b60e2864028", "65a8148f5a895d351ae839a2", "6a1e9b856bdba02a5dd04fb1", "6a2c271a3da9c60770fbc6f5"]
owner: "Connor Laughlin"
verifier: "Needs owner assignment"
last_verified: null
generated_at: "2026-06-17"
related: [...]
keywords: [...]
---
```
Note `source_record_ids` is itself a link back to Responsive/docx `Question Id`/`ID` values (two of the eight in this example — `6509ff51f8674b60e286433c` and `651706a5115cbe123eae198f` — are literally the IDs sampled in this recon's §1/§5 spot-checks), confirming all three sources share one ID space.

---

## 4. Canonical-facts registry (`00-1-canonical-facts-registry.md`)

**Facts**

- Table columns: `Fact`, `Value`, `Scope`, `Proof status`, `Verifier`, `Notes`.
- Row count: **22** (task brief estimated ~19; the registry has grown since — two rows were added 2026-09-02 for a DebtNext acquisition date and an NYC SHIELD rule date, and several Notes fields carry later owner-approval addenda dated through 2026-08-28).
- Numeric rows (18 of 22): Managed receivables, Recovered FY2025, Company revenue, Company headcount, Operational scale, PULSE denial overturn, PULSE payment per appeal, PULSE time-to-appeal, dPlat monthly placements, UAS clients, UAS outstanding loans, Data sets, Annual US denial cost, Clearlake debt reduction, Clearlake acquisitions, Partner/attorney network, Epic penetration, Retail clients.
- Non-numeric rows (4 of 22): DebtNext acquisition announced (a date), NYC SHIELD rule effective date (a date), Certifications (a list of names), Compliance oversight message (a verbatim approved quote).

**Full table, verbatim**

| Fact | Value | Scope | Proof status | Verifier | Notes |
|---|---|---|---|---|---|
| Managed receivables | $60B+ | Cross-LOB | verified | Michael Orefice | Resolved. $60B+ is the cross-LOB figure. $20B+ is ARM-specific only. Never conflate. Owner approval 2026-08-28 (Connor Laughlin): $60B+ is valid and approved across all mediums; correct any surface still showing an unlabeled $20B+, starting with tsico.com "Why TSI". |
| Recovered, FY2025 | $1.5B+ | Cross-LOB | verified | Michael Orefice | Confirmed: $1.5B+ recovered in 2025. Note the scope is calendar 2025, not a rolling 12 months. |
| Company revenue | ~$454M | Corporate | verified | — | Reported. |
| Company headcount | 4,900 | Corporate | verified | — | Total employees. Do not conflate with agent count. |
| Operational scale | 20+ sites, 10,000+ agents | Cross-LOB | verified | — | Operational capacity, likely includes contracted seats. Use for scale, not headcount. |
| PULSE denial overturn | 86% | Healthcare RCM | verified | Angela Armstrong | Validated by Angela Armstrong. Owner decision 2026-08-28 (Connor Laughlin): registry governance stands; usable per normal gates. External-facing use should still cite methodology when challenged (Aug 2026 audit found no public methodology). |
| PULSE payment per appeal | +43% | Healthcare RCM | verified | Angela Armstrong | Validated by Angela Armstrong. |
| PULSE time-to-appeal | -50% | Healthcare RCM | verified | Angela Armstrong | Validated by Angela Armstrong. |
| dPlat monthly placements | $100M+ | DebtNext | verified | Paul Goske | COI gate resolved. Treat like any other LOB figure. |
| DebtNext acquisition announced | September 15, 2025 | DebtNext / Corporate | verified | — | Source: TSI press room and PR Newswire release dated 2025-09-15. Article 06-1's "early 2025" (from an RFP answer) is wrong; use this date. Added 2026-09-02. |
| NYC SHIELD rule effective date | January 1, 2027 | ARM compliance | verified | Andrew Budish | DCWP moved it from September 1, 2026 (announced July 2026; DCWP FAQ dated 2026-08-04). Retire any "September 1, 2026" language, including the live tsico.com Reg F article. Added 2026-09-02. |
| UAS clients | 500+ | Loan Servicing | verified | Patty Peterson | $6B+ outstanding loans. |
| UAS outstanding loans | $6B+ | Loan Servicing | verified | Patty Peterson | — |
| Data sets | 1B+ | Cross-LOB | verified | — | Canonical: 1B+ data sets used in TSI's algorithms and analytics. Retire the 500M+ figure. |
| Annual US denial cost (macro) | $25.7B primary / $19.7B conservative | Market | verified | — | Premier 2023 primary; Aspirion lower bound. Not a TSI stat. |
| Clearlake debt reduction | 91% (~$460M) | Corporate | verified | — | PE narrative. |
| Clearlake acquisitions | 8+ since 2018 | Corporate | verified | — | — |
| Partner / attorney network | 538 | ARM | needs-verification | Andrew Budish | Sign-off required. |
| Epic penetration (healthcare clients) | 80%+ | Healthcare RCM | verified | Angela Armstrong | From RFP library. |
| Certifications | SOC 2 Type II, HITRUST, FISMA, NIST CSF 2.0, PCI DSS 4.0, ISO 27001, HIPAA | Cross-LOB | external-safe | Andrew Budish | Confirm scope per entity. |
| Retail clients | 100+ (Target, Walmart, Walgreens and others) | ARM/Commercial | needs-verification | Barb Lucas | Named clients need written consent. |
| Compliance oversight message | "Independent oversight, led by former federal regulators. NIST-aligned controls under it." | Cross-LOB | verified | Andrew Budish | Approved verbatim 2026-08-20, relayed by Connor Laughlin. Replaces certification-list messaging in video and campaign copy per Connor's standing direction; background in article 09-1. Cert list stays available for RFP/security-questionnaire use. |

---

## 5. Dedup check — library-doc questions vs. Responsive export

**Method:** sampled 20 random Library-doc entries (seed 42), looked up each entry's `Question Id` (from its 36-row metadata table) against the combined `ID` column across all 3,364 Responsive rows.

**Result: 20/20 (100%) matched by ID.** Of those 20 ID matches, **18/20 (90%) had text-identical questions** after whitespace normalization (collapsing runs of whitespace and lowercasing); **2/20 (10%) differed only in whitespace**, not content:
- One case: the docx collapsed a literal tab character to a plain space (`"b.Government..."` in the docx vs. `"b.\tGovernment..."` in the xlsx).
- One case: the docx collapsed a line break inside the question into a space (`"...BankruptcyIn event..."` in the docx vs. `"...Bankruptcy\nIn event..."` in the xlsx).

**Conclusion:** the Library doc is a filtered subset of the same underlying Responsive records (joined 1:1 on `Question Id` / `ID`), not a separately authored corpus. The Word-to-text conversion used to produce the docx strips/collapses internal whitespace (tabs and newlines within a question or answer become single spaces), so a `retrieve` importer that dedupes across sources should **join on ID, not on exact text match** — text-only matching would miss the ~10% of entries where whitespace was mangled in transit.

---

## 6. SME and contributor list (`TSI RFP SME and Contributor List v3.xlsx`)

**Facts**

- Sheets: 1 (`Sheet1`).
- Layout: row 1 is a title cell (`"TSI RFP SME/Contributor List"`), row 2 is the real header, rows 3-56 are data.
- Columns (row 2 header, verbatim): `Name`, `Title ` (trailing space in the source), `Department`, `Phone`, `Email`, `RFP Responsibility`, plus one trailing all-empty column.
- Row count: **54 data rows**, all non-blank.

**Sample rows (emails masked)**

| Name | Title | Department | Phone | Email | RFP Responsibility |
|---|---|---|---|---|---|
| Angela Bjostad | Facility Services Analyst | Facilities | 540.270.3574 | angela.bjostad@… | Maintains current office location and facility info |
| Angela Hughes | VP, Claims Processing & Attorney Network Services | Attorney Network Services | 708-203-3064 | angela.hughes@… | Legal services pricing approvals and oversight on ANS process questions; Attorney network services litigation process and performance questions |
| Wayne Shapley | President | Executive | (empty) | wayne.shapley@… | TSI Canada pricing approvals/form signatures |

(Note: source emails are `first.last@tsico.com`/`.ca` style except a few Convergent-domain and initial-based addresses, e.g. `Abjostad@ConvergentUSA.com` — masked above per instructions.)
