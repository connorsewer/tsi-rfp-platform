# Component inventory

Every shared component, where it comes from, and why. Tokens and rules: [`docs/DESIGN.md`](../DESIGN.md). Page usage: [`pages/`](pages/).

**Stack facts (checked 2026-09-22).** shadcn `base-nova` style, `@base-ui/react` 1.8. `npx shadcn view <item>` confirms which Base UI primitive each registry item wraps. Sizes are bundlephobia whole-package min+gzip; tree-shaken cost is lower where noted. Nothing in this file is installed yet; `BUILD-PLAN.md` names the work order that adds each package.

**Installed now (2026-09-24, design audit Wave 0).** `components/ui/`: badge, button, card, dialog, input, label, select, separator, sheet, sonner, table, textarea, tooltip, plus tabs, toggle, toggle-group, dropdown-menu, popover, alert-dialog, checkbox, radio-group, field and skeleton from the registry. All restyled to DESIGN.md tokens: type scale (`text-meta`, `text-table`, `text-body`, `text-title-sm`, `text-title`, `text-figure`), `shadow-overlay` on floating layers, `bg-scrim` behind modals with no blur, 8 px sheet slide over `--dur-3`, `focus-ring` utility. `outline` buttons are an alias of `secondary`. Registry files import `cn` from `@/lib/utils`, never from `cn` (that copy has no config and drops the text-size tokens, audit DS-20). Shared product pieces live in `components/tsi/` (section 3).

**Base UI compatibility key.** *Native*: the base-nova item is built on Base UI. *Headless*: no UI primitive underneath, works with anything. *Radix inside*: the package bundles Radix internally; allowed only where noted, never mixed into our own primitives.

## 1. Build from shadcn (base-nova, Base UI)

| Component | shadcn item → Base UI primitive | Base UI | Used for | Why |
|---|---|---|---|---|
| Button, ButtonGroup | `button`, `button-group` → `use-render` | Native | Every act | Already in repo; restyle to primary (ink) / secondary / ghost, 32 and 24 px |
| Input, Textarea, Field, Label | `input`, `textarea`, `field`, `label` | Native | Forms, rationale fields | `field` gives label, help and error wiring for free |
| InputGroup | `input-group` | Native | Search box with kbd hint, inputs with units | Needed by `command` and `combobox` |
| Select | `select` → `select` | Native | Tier, provider, disposition | Already in repo |
| Combobox | `combobox` → Base UI combobox | Native | Owner and SME pickers over 54 people | Typeahead over a long list; Select can't search |
| Checkbox, RadioGroup, Switch | `checkbox`, `radio-group`, `switch` | Native | Portal checklist, decision choice, settings | Decision choice is a radio group with no default |
| Tabs | `tabs` (variant `line`) → `tabs` | Native | Stage bar, detail tabs (Content, Evidence, Versions...) | Keyboard arrows and roving focus built in |
| ToggleGroup | `toggle-group` → `toggle-group` | Native | Segmented sub-nav, density, list/answer toggle | One control for all segmented filters (audit: three filter styles today) |
| Tooltip | `tooltip` → `tooltip` | Native | Truncated cells, icon buttons, rail collapsed | Already in repo |
| Popover | `popover` → `popover` | Native | Filter menus, column picker, chip explanations | |
| HoverCard | `hover-card` → `preview-card` | Native | Hover preview of a citation or library item | Preview before opening the panel |
| DropdownMenu, ContextMenu | `dropdown-menu` → `menu`, `context-menu` | Native | Row actions, "more" menus | Right-click on a table row mirrors the row menu |
| Dialog, AlertDialog | `dialog`, `alert-dialog` | Native | Confirm destructive acts, New intake | AlertDialog for "this can't be undone" |
| Sheet | `sheet` → `dialog` | Native | Always-human act forms opened from Today; mobile rail | Side sheet keeps the queue visible |
| Drawer | `drawer` → Base UI drawer | Native | Evidence panel below 1024 px; SME packet evidence on phone | Replaces Vaul: Base UI ships its own, no Radix |
| Badge | `badge` | Native | Base for Tag and StatePill only | Governance chip is custom (below) |
| Avatar | `avatar` → `avatar` | Native | Actor initials on decisions, owners | |
| Kbd | `kbd` | Headless | Shortcut hints on buttons and menus | |
| Skeleton, Spinner, Progress | `skeleton`, `spinner`, `progress` → `progress` | Native | Loading rows, running jobs, batch progress | Skeleton only for first load, never over existing content |
| Empty | `empty` | Headless | Every empty state | One structure: what's missing, one next act |
| Item | `item` | Native | Queue items, library cards, SME list rows | Consistent list-row anatomy |
| ScrollArea | `scroll-area` → `scroll-area` | Native | Evidence panel, queue list | Independent scroll regions in the shell |
| Collapsible | `collapsible` | Native | "Show extracted text", claim details | |
| Breadcrumb | `breadcrumb` | Native | Top bar | |
| Separator | `separator` | Native | | Already in repo |
| Table | `table` | Headless markup | Rendering layer under TanStack Table | Already in repo; restyle per DESIGN.md Tables |
| Sidebar | `sidebar` | Native | The rail | Collapse, mobile sheet and keyboard toggle come built in |
| Calendar | `calendar` (react-day-picker + date-fns) | Headless | Deadline and due-date confirmation | Wave 2; a native `datetime-local` input covers Wave 1 |

## 2. Adopt from a named library

| Component | Package | Size (min+gz) | Base UI | Used for | Why |
|---|---|---|---|---|---|
| DataTable | `@tanstack/react-table` v9 | 31 KB | Headless | Library (3,520 rows), requirements (84), intake, activity, portfolio | Sorting, filtering, column visibility and row selection without writing them; pairs with shadcn `table` markup |
| Virtual rows | `@tanstack/react-virtual` v3 | 7.6 KB | Headless | Library table and Answers list | 3,520 rows at 36 px is 127,000 px; virtualize past about 200 rows |
| CommandPalette | `cmdk` v1 via shadcn `command` | 14.6 KB | Radix inside (cmdk depends on `@radix-ui/react-dialog`) | ⌘K | shadcn's base-nova `command` wraps cmdk's list in a Base UI dialog. We never render `Command.Dialog`, so the Radix dialog stays unused code. Accept it; no Base UI command list exists |
| Toasts | `sonner` v2 via shadcn `sonner` | 9.2 KB | Headless | "Approved as Nikki Parker", Undo, job finished | shadcn's item also pulls `next-themes`; we already need it for dark mode in Wave 2 |
| Resizable panes | `react-resizable-panels` v4 via shadcn `resizable` | 12.6 KB | Headless | Evidence panel, search three panes, Answers list/editor | Keyboard-resizable separators and persisted layouts |
| URL state | `nuqs` v2 | 6.1 KB | Headless | Filters, sort, `?q=` selected requirement, `?ev=` evidence panel | Deep links and Back work; server components read the same params. Needs the `NuqsAdapter` for Next app router in the root layout |
| Rich-text editor | `@tiptap/react` + `@tiptap/starter-kit` v3 (+ table, link extensions) | about 103 KB for starter-kit alone | Headless | Content detail body (Wave 2), answer editor (Wave 2) | Stores JSON, renders to HTML and DOCX. Load with `next/dynamic` on the edit route only. Wave 1 keeps the plain textarea |
| Text diff | `diff` v9 (jsdiff) | 7.8 KB | Headless | Versions tab, change proposals, "edited since approval" | Word-level diff we render ourselves in two columns. `react-diff-viewer-continued` (50 KB, emotion CSS-in-JS) and `@git-diff-view/react` (322 KB) are too heavy for prose |
| Motion (Wave 2 only) | `motion` v13, `LazyMotion` + `m` | 46.6 KB whole; about 5 KB with `LazyMotion`/`domAnimation` | Headless | Row reorder when an approval lands, queue item exit | CSS transitions and Base UI `data-starting-style`/`data-ending-style` cover everything in Wave 1 |

### Considered and not adopted

| Library | Why not |
|---|---|
| Vaul | Base UI's drawer covers it without Radix |
| Recharts (shadcn `chart`), 148 KB | The health strip is four numbers and three bar meters; CSS draws them. Revisit for a Wave 2 reports page with real time series |
| Tremor, 217 KB | Heavy, Tailwind 3 heritage, its own visual language |
| Phosphor, Tabler icons | Lucide is installed; one icon family per product |
| Lottie, Rive | One CSS "AI is working" treatment is enough; no animation runtime for one illustration |
| Magic UI, Aceternity UI | Allowed only for the sign-in page and one first-run empty state (Wave 2, optional). Never on a table, form or review screen |
| 21st.dev, Cult UI, Animata, React Bits, HyperUI, Kibo UI, ReUI, coss.com, shadcnblocks, Tremor blocks | Inventoried in [`component-sources.md`](component-sources.md) with a Base UI verdict and the page each pick fits. Nothing there replaces a row above; coss.com (built on Base UI) is the first place to look for a second design of a primitive |
| react-diff-viewer-continued, @git-diff-view/react | See Text diff |

## 3. Custom (built here, on the primitives above)

| Component | Built on | Used on | Notes |
|---|---|---|---|
| `AppShell` | `sidebar`, `breadcrumb`, `resizable`, `scroll-area` | Every page | Rail, top bar, page slot, evidence panel slot. Owns `[` (rail) and `⌘\` (panel) shortcuts |
| `PageFrame`, `PageHeader`, `SectionHeading` | plain markup (`tsi/page-header.tsx`) | Every page | Frame widths `pane` 44rem, `split` 54rem, `wide` 64rem. Header: title 18/24, one facts line (`meta`), actions right, view switcher (`nav`) under the title. No intro paragraph. Built |
| `RfpHeader` + `StageBar` | `tabs` (line) | `/rfps/[id]/*` | One-line facts row and Package · Decide · Write · Submit · Activity; Wave 1 maps existing routes (IA.md migration rule) |
| `SubNav`, `Segmented` | links / Base UI `toggle-group` (`tsi/sub-nav.tsx`) | Page views, stage sub-views, in-place view toggles | One segmented look: track, raised selected segment, concentric radii, optional count. `SubNav` segments are `Link`s with `aria-current`; `Segmented` is a controlled toggle group with arrow keys. Built |
| `GovernanceChip` | `badge` | Everywhere a verdict shows | Props: `family`, `label`, `icon?`, `suggested?`, `by?`. Replaces `GovernanceChip`, `TrustChip` and the ad hoc chip spans in 10 files |
| `VerdictRollup` | `GovernanceChip` | Rows with many claims | Fixed order, zeros hidden, spelled-out accessible name |
| `ConfidenceMeter` | plain markup | Extraction, decision, drafts, intake | Replaces `ConfidenceBand`; neutral bars, band word, number |
| `StatePill` | `badge` | Lifecycle, response, SME, job states | `mine` variant for the viewer's move |
| `PendingApproval` | `hover-card` | Every policy value | Dotted underline, approver, link to `/policy` |
| `EvidencePanel` | `resizable`, `scroll-area`, `tabs`, nuqs | Shell | Reads `?ev=`; renders one of five kinds (chunk, item, fact, run, event) with its locator highlighted |
| `CitationRef` | `hover-card`, `Link` | Answers, claims, extracted fields | Numbered pill "[3]" or locator text; hover previews, click opens `?ev=`. Replaces `Citation` (which navigated to Package) |
| `ClaimRow` | `collapsible`, `GovernanceChip`, `CitationRef` | Write, SME packet | Claim text, verdict, support class, sources |
| `LibraryCard` | `item`, `GovernanceChip` | Evidence panel, search results, drafting | Title, first 200 characters, trust, facets, owner, last reviewed, used-in count, why it matched |
| `HumanActForm` | `sheet` or inline, `field`, `radio-group`, `textarea`, `avatar` | Every always-human act | Evidence summary, recommendation labelled "suggested" and never preselected, required rationale, "Records as <name>", act-named primary button, override reason when the choice differs |
| `QueueItem` / `DecisionQueue` | `item`, `scroll-area`, nuqs | Today | J/K move, Enter opens, `⌘↵` submits the open act |
| `DataTable` | TanStack Table + virtual + shadcn `table` + nuqs | All tables | Density-aware row height, sticky header, column menu, URL-synced sort and filters, empty and loading rows |
| `FacetFilter` | `popover`, `checkbox`, `command` | Library, requirements, activity | One pattern replaces the chip clouds (19 chips on Timeline today) |
| `JobStatus` + `JobTray` | `progress`, `spinner`, `sonner` | Any page that starts a model job | "Checking claims 4 of 6", cancel where the job allows, toast on finish |
| `HealthStrip` | plain markup | Library home | Four figures with meters: approved, with owner, stale, median days since review |
| `DiffView` | `diff` | Versions, proposals, SME edits | Two-column word diff, additions and removals marked with underline and strike as well as color |
| `KbdHint`, `ShortcutsDialog` | `kbd`, `dialog` | Everywhere; `?` opens the list | |
| `EmptyState` | plain markup (`tsi/empty-state.tsx`) | Every list, chart and pane | `inline`: one quiet line that never keeps the height of what it replaces. `panel`: title, one sentence, one next act. Built |
| `Meter` | plain markup (`tsi/meter.tsx`) | Spend, coverage, progress against a whole | Neutral `track` and `fill-strong`, `role=meter`, figure beside it. Built |
| `SubmitButton` | `button` + `useFormStatus` (`tsi/submit-button.tsx`) | Every server-action form | Disabled with a spinner while pending, optional `pendingLabel`. Built |
| `FormField` | `field` (`tsi/form-field.tsx`) | Forms | Label, one control, hint and error wired with ids and `aria-describedby`. Built |
| `TextLink` | `next/link` (`tsi/text-link.tsx`) | Links in text and rows | Link color, hover underline, shared focus ring. Built |
| `Avatar` | plain markup (`tsi/avatar.tsx`) | Owners, actors, SMEs | Initials on the neutral `avatar` token, name as the accessible label. Built |

## Migration of existing shared UI

| Today | Becomes | Wave |
|---|---|---|
| `components/rfp/chips.tsx` (`StateChip`, `TrustChip`, `GovernanceChip`, `PendingApprovalChip`) | `StatePill`, `GovernanceChip`, `PendingApproval` in `components/tsi/` | 1 (new components land; old exports re-export the new ones so pages keep compiling) |
| `components/rfp/confidence-band.tsx` | `ConfidenceMeter` (same props) | Done; the old file is deleted |
| `components/rfp/citation.tsx` | `CitationRef` (opens the evidence panel) | 1 |
| `components/rfp/workspace-header.tsx` + `app/rfps/[rfp_id]/active-tab.tsx` | `RfpHeader` + `StageBar` | 1 |
| `components/shell/*` | `AppShell` | 1 |
| `components/work/command-center-table.tsx` | `/rfps` portfolio `DataTable` | 2 |
| Page-local filter chips (`components/extract/filter-chips.tsx`, timeline chips) | `FacetFilter` | 2 |
