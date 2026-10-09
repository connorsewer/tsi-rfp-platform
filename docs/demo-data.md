# Demo data

The demo data is the set of RFP packages and library files Nikki Parker provided for the 2026-09-25 demo (the Saskatchewan, Unity Health and Denver Health packages, the library document and the Responsive exports). It is not in the repo. It lives in Connor's workspace; ask Connor for a copy and where it sits on his machine.

- Read it; never modify it.
- The library import reads it from `RFX_DATA_ROOT` and `RFX_KNOWLEDGE_ROOT` (`src/lib/retrieve/import/index.ts`). Set both to your own copy; the defaults are paths on Connor's laptop.
- The demo package loader (`src/lib/ingest/demo-load.ts`) looks under your home directory at the same layout as Connor's workspace.
- Directory names in that workspace contain spaces. Quote paths.
- For UI checks without Nikki's data, use the fixture: `DATABASE_PATH=data/ui-fixture.sqlite npx tsx scripts/seed-ui-fixture.ts`, then run `next dev` against it.
