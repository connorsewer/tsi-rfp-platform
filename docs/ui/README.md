# UI spec index

Written 2026-09-22 for the Friday demo and after. Decisions: `docs/DECISIONS.md` D-016 (skills), D-017 (direction).

| File | What |
|---|---|
| [`../DESIGN.md`](../DESIGN.md) | The design language: tokens (OKLCH), type, layout and density, governance encoding, motion, icons, voice. Lints with `npx @google/design.md lint docs/DESIGN.md` |
| [`audit/AUDIT.md`](audit/AUDIT.md) | Why the current UI feels disconnected, with screenshots in `audit/screens/` and `audit/fold/` |
| [`IA.md`](IA.md), [`ia.png`](ia.png) | Navigation, route map, migration rule, where the library meets the RFP |
| [`decisions/`](decisions/) | The four rendered decisions (typeface, front door, stages, accent) and the governance legend |
| [`components.md`](components.md) | Every shared component: shadcn base-nova, adopted library, or custom, with Base UI notes and sizes |
| [`component-sources.md`](component-sources.md) | Outside component libraries inventoried, with the page each pick fits |
| [`pages/`](pages/) | One spec per page (Wave 1 and Wave 2) |
| [`prototypes/`](prototypes/) | Static prototypes on real demo data: `today.html`, `library.html`, `write.html`. Regenerate data with `python3 docs/ui/prototypes/extract-data.py` (read-only) |
| [`BUILD-PLAN.md`](BUILD-PLAN.md) | Wave 1 and Wave 2 work orders, file lanes, schedule, cut line |
| [`check-contrast.py`](check-contrast.py) | WCAG contrast and gamut check for the tokens |
| [`accessibility.md`](accessibility.md) | What accessibility checks run today and how (alert or status, dialog focus, contrast); no conformance claim |
