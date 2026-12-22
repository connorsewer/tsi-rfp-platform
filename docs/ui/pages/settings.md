# Settings

`/settings` · Wave 2 (restyle) · Replaces `/settings`

## Job
Set which provider and model each tier uses, see which keys are present, watch spend against ceilings, load the demo data, and set per-user display preferences.

## Users and the act it leads to
Connor (admin), rarely; Nikki once to load demo data. Acts: save model tiers, load demo packages. Spend moves here from the top bar (IA: "Model spend moves off the top bar into Settings and the RFP header").

## Layout
```
+--------+-------------------------------------------------------------------------------------+
| rail   | Settings                                                                    ⌘K      |
|        +-------------------------------------------------------------------------------------+
| ADMIN  | Settings                                                                            |
| >Settin| OpenAI working provider · $2.49 of $10.00 spent                                     |
|  Policy|-------------------------------------------------------------------------------------|
|        | [Models] [Keys] [Spend] [Demo data] [Display]         (SubNav, anchors)            |
|        |-------------------------------------------------------------------------------------|
|        | Models                                                                              |
|        | Fast tier      Provider [OpenAI v]  Model id [gpt-...          ]  extraction, class. |
|        | Reasoning tier Provider [OpenAI v]  Model id [gpt-...          ]  drafting, triage   |
|        |                                                          [Save models]              |
|        | Keys           Anthropic  No key   OpenAI  Key present   Azure No key  Google No key|
|        | Spend          Provider | Ceiling            | Spent  | Status                      |
|        |                OpenAI   | $10.00 (.env)      | $2.49  | Pending approval: Connor    |
|        | Demo data      Saskatchewan, Unity Health, Denver Health   [Load demo packages]     |
|        | Display        Density ( ) Comfortable ( ) Compact   Theme ( ) Light ( ) Dark ( ) System |
+--------+-------------------------------------------------------------------------------------+
```
- One column, sections separated by borders, no cards (AUDIT). A `SubNav` of anchors at the top.

## Elements
| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Header | Facts line | `PageHeader` | new | `AI_DEFAULT_PROVIDER` env, `costSummary(db).total_usd`, `ceilingFor()` | Replaces the lede |
| Models | Provider per tier | `Select` | `settings-forms.tsx` `ModelForm` | `getTiers(db)`, `AI_PROVIDER`, `MODEL_TIER` | Help per tier: "Extraction and classification" / "Drafting, triage synthesis, verification" |
| Models | Model id per tier | `Input` with default hint | `ModelForm` | `defaultModelFor(provider, tier)` | Placeholder shows the default |
| Models | Save models | `Button` primary | `ModelForm` | `saveTiers` | Toast "Models saved." |
| Keys | Key presence | list with `StatePill` | settings page | `process.env[KEY_ENV_VAR[provider]]` presence only | "Key present" / "No key", neutral (was green). Values never render (`CONVENTIONS.keys`) |
| Spend | Spend table | `DataTable` compact | settings page | `ceilingFor(provider)`, `costSummary(db).by_provider`, `total_usd` | Money right-aligned, two decimals |
| Spend | Ceiling status | `PendingApproval` | settings page | `policy.spend.ceilings_usd` approver | Not amber |
| Spend | By RFP | `DataTable` compact | new | `sum(ai_runs.cost_usd)` by `rfp_id` | SGI $0.71 over 21 runs; links to Activity with AI detail on |
| Demo data | Load demo packages | `Button` secondary + `JobStatus` | `DemoDataForm` | `loadDemoPackages` | Status line lists the three packages |
| Display | Density | `RadioGroup` | new | per-user preference (local) | Same as `⌘⇧D` and the rail footer toggle |
| Display | Theme | `RadioGroup` | new | `data-theme` | Dark ships in Wave 2 (DESIGN Themes) |

## States
| State | What renders |
|---|---|
| Empty | No tier saved: form shows defaults with "Using default" hint. No RFPs in spend-by-RFP: "No model spend yet." |
| Loading | Section skeletons |
| AI job running | Demo load: `JobStatus` "Loading packages 2 of 3" |
| Error | Save or load error under its button in form-error style |
| Partial data | Provider with no ceiling in `.env`: "Policy default" beside the value |
| Ceiling reached | Spend row reads "Ceiling reached. The gateway refuses new calls to OpenAI." with `octagon-x`: a refused precondition, so the blocked slab applies |
| Permission-limited | Non-admins see Display only; the other sections read "Connor Laughlin manages models and spend" |

## Keyboard
| Key | Does |
|---|---|
| J / K | Next or previous section |
| ⌘↵ | Save the focused form |
| ⌘⇧D | Toggle density |
| ? | Shortcuts |

## Always-human rule
None. Settings changes are configuration, logged with the actor, but not on rule 12.

## Copy
- Title "Settings". Sections "Models", "Keys", "Spend", "Demo data". Display (row density) is in the rail footer, not here.
- Buttons "Save models", "Load demo packages".
- Keys help: "Presence only. Keys live in .env and never show, log or send."
- Spend help: "The gateway refuses a call that would cross a ceiling."

## Open questions
- The owner form's copy says "Import the SME list from Settings", but Settings has no import. Add an "Import people" section, or change that copy?
