# Loading the full library

How TSI's content gets onto the library's shelves: the written answers that are already imported, the files from Joana's SharePoint cleanup, the SME list, and the optional tagging pass. Decision: D-020.

## What goes where

| SharePoint folder | Shelf | Read from the folder and filename |
|---|---|---|
| Compliance and certifications (IT Attachments: AOC, SOC, ISO, HITRUST, licenses, policies) | Certifications | Document type, TSI or TSI Canada, year, valid-through date |
| Insurance certificates and W-9s | Insurance and tax | Insurer or form, entity, valid-through date |
| Key personnel resumes and bios (subfolders kept), org charts | People | Person's name, team (the subfolder), resume, bio or org chart |
| RFP templates (2026) | Templates | Template name, year |
| SME list (Process Documents) | People, and it fills the owner roster | Subject area, department, team, person, role (owner, backup, approver), phone, email |
| Anything else | Other documents | The filename |
| `Archive` (a folder at any depth) | Kept, marked archived, hidden unless filtered | |

Written answers (Responsive export, the library document) and KB articles stay on the Answers and Knowledge articles shelves. `src/lib/retrieve/import/index.ts` imports them from Connor's Mac.

## Conventions for the cleanup

1. One folder per topic, named as in Nikki's email, with an `Archive` folder beside them. Keep the resume subfolders.
2. Filenames say what, who and when: `PCI AOC - TSI - 2026.pdf`, `Certificate of Insurance - TSI Canada - exp 2027-03-31.pdf`. Anything that expires puts the date in as `exp YYYY-MM-DD` (also read: `valid through 3/31/2027`, `6-1-25 to 6-1-26`).
3. "TSI Canada" in every Canada filename. Everything else counts as TSI.
4. One person per resume or bio: `First Last - Resume.docx`, `First Last - Bio.docx`.
5. No password-protected files. The import stores them but can't read them, and it lists them.
6. Real PDFs or Word files rather than scans where possible. Scans are stored and flagged "no searchable text".
7. SME list: the subject-area-first map, one row per person per subject, with the columns `Subject Area`, `Covers`, `Library Domain`, `Segment`, `Department`, `Team`, `Person`, `Title`, `Role`, `Phone`, `Email`, `Flag`. Role is Owner, Backup, Approver, Contributor or Routes to. A Flag of `Leaving` ends that person's current ownership, so questions stop routing to them, and keeps them on older records. Segment `TSI Canada`, `Healthcare…` or `BPO` scopes the row to that line of business; anything else covers all of them. Claude's draft of this map is `sme/sme-map-by-subject-area-draft.xlsx` in the project files, built from the v3 list. The import reads the first sheet with a `Person`, `SME` or `Name` column, so a read-me sheet can come first. Two older shapes still read: one row per subject area (`Subject Area`, `SME`, `Title`, `Phone`, `Email`, `Backup`, `Backup Phone`, `Backup Email`), and the v3 per-person list (`Name`, `Title`, `Department`, `Phone`, `Email`, `RFP Responsibility`). The import lists every subject area with no owner or no backup, everyone leaving, and every contact with no phone or email.

Versions: when two files are the same document for the same entity (same name once dates are dropped), the newest one is current. The older one is marked superseded and links to the newer one. Moving it to Archive is still the cleaner fix.

## Running it (Connor, on the Mac)

```sh
# 1. SharePoint site -> Documents -> 0100 - N Drive Copy -> Sync. It appears in Finder under the TSI OneDrive.
# 2. File the documents (no model calls; safe to rerun):
npx tsx scripts/import-library-docs.ts "$HOME/Library/CloudStorage/OneDrive-<TSI>/<site> - 0100 - N Drive Copy"
# 3. Refine (D-027): fold duplicates and flag answers that disagree. Jev decides the close calls.
npx tsx scripts/refine-library.ts --dry-run   # words only: what folds, and how many pairs wait for Jev
npx tsx scripts/refine-library.ts
# 4. Optional tagging pass (D-020). Check the estimate first, then run it:
npx tsx scripts/enrich-library.ts --dry-run
npx tsx scripts/enrich-library.ts
```

The refine pass keeps one copy of each answer for drafting. Copies and near-copies fold into the approved or most-used one, which picks up their question wordings so every way the question was asked still finds it. Answers to the same question that give different facts (a headcount, a date) are marked on both library pages so someone can keep the current one and reject the other. Answers that are empty or only say "See attached" are skipped by drafting. Nothing is deleted and no status changes. It asks Jev at most 2,000 questions per run and remembers every answer, so a rerun only asks about text that changed.

The import prints what went on each shelf, followed by lists to follow up with Joana: expired files, anything dated 2024 or earlier that isn't in Archive, superseded versions, scans, unreadable files, duplicates, and the SME list's gaps. Files are copied to `data/library/`, so the SharePoint folder can change afterwards without breaking anything.

The tagging pass stops at $3 of OpenAI spend or 5,000 TypeSafe calls, whichever comes first. Rerunning it continues where it stopped. A 3-item trial cost $0.0006, so the full library should cost about $0.75. It only adds topics it is at least 80% sure of, and it writes summary lines and suggestions. It never changes trust status.

## Getting it onto the shared site

The first time, or to replace everything: pack the laptop data (`npx tsx scripts/pack-hosted-data.ts`, which now includes `data/library`) and upload it as in `docs/DEPLOY.md`. This replaces the hosted database, including anything Nikki changed there.

After Nikki is using the site, send only the new files. That leaves her edits alone:

```sh
tar czf library-update.tar.gz -C "<the synced folder, or a folder with just the new files>" .
railway volume files upload library-update.tar.gz /app/data/library-update.tar.gz --overwrite   # or: railway volume browse
railway redeploy
```

On boot, `scripts/start-hosted.sh` imports that archive into the hosted library and renames it. Run the tagging pass on the hosted copy only with its own OpenAI key and ceiling set.
