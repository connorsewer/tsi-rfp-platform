# Component sources

An index of external component libraries to draw from when building TSI RFX. Read
[`components.md`](components.md) first: if a component is already named there (build
from shadcn, or an adopted headless library), use that and stop, this file is only for
filling gaps or finding a reference implementation. Routes and wave numbers come from
[`IA.md`](IA.md); page specs live in [`pages/`](pages/).

## How to use this index

1. Check `components.md` first. If the component exists there, use it, this file is for gaps only.
2. Prefer a library built on Base UI (coss.com/ui, shadcn's own blocks) so nothing needs porting.
3. Then a headless library (no Radix, no Base UI) such as HyperUI or Kibo UI's Tailwind markup.
4. Port from Radix only when nothing above covers the need (Kibo UI, ReUI, Cult UI, most shadcnblocks.com and 21st.dev items).
5. Never pull a marketing-effect library (Magic UI, Aceternity UI, Animata, React Bits, Hover.dev, CodedVisuals, Uiverse) onto a table, form, or review screen. The only allowed spots are the sign-in page, an empty state, and the one "AI is working" treatment.

## Master table

| Component idea | Library | URL | Built on | Base UI verdict | Fits | Wave | Notes |
|---|---|---|---|---|---|---|---|
| Combobox / autocomplete reference | coss.com (Origin UI) | https://coss.com/ui | Base UI | Works as is | Combobox (owner and SME pickers) | 1 | Compare against the base-nova `combobox` before adding; same primitive family |
| Segmented control reference | coss.com (Origin UI) | https://coss.com/ui | Base UI | Works as is | ToggleGroup / SubNav | 1 | Second opinion on the ToggleGroup-as-links pattern in components.md |
| Meter / OTP field reference | coss.com (Origin UI) | https://coss.com/ui | Base UI | Works as is | ConfidenceMeter | 1 | Native Meter primitive to check against the custom plain-markup meter |
| Data table block | shadcnblocks.com | https://www.shadcnblocks.com/ | Base UI (selectable) or Radix | Works as is when Base UI is selected at generation time | DataTable on content-home.md, package/requirements | 2 | Paid (Pro $149 lifetime past the free tier); confirm Base UI is picked, Radix is still the site default for older blocks |
| Application shell block | shadcnblocks.com | https://www.shadcnblocks.com/ | Base UI (selectable) | Works as is | AppShell reference | 1 | Reference only, AppShell is already spec'd in components.md |
| Dashboard block | shadcnblocks.com | https://www.shadcnblocks.com/ | Base UI (selectable) | Works as is | rfps-portfolio.md | 2 | Paid tier |
| Kanban board | Kibo UI | https://www.kibo-ui.com/ | Radix | Needs porting (Radix DnD + Popover internals) | decide.md (Plan) | 2 | Free and open source, `npx kibo-ui add`; check the drag library it wraps before porting |
| Dropzone | Kibo UI | https://www.kibo-ui.com/ | Radix | Needs porting (Radix internals unconfirmed per-component) | package.md (Files upload) | 2 | |
| List | Kibo UI | https://www.kibo-ui.com/ | Radix | Needs porting | LibraryCard / QueueItem reference | 1 | Reference for row anatomy only, `Item` in components.md already covers this |
| Tree | Kibo UI | https://www.kibo-ui.com/ | Radix | Needs porting | Requirements hierarchy on package.md | 2 | |
| Data grid | ReUI | https://reui.io/ | Radix | Needs porting (Radix Popover/Dialog under filters and column menus) | DataTable, content-home.md | 1/2 | Has virtualization, grouping, filtering built in; compare effort against TanStack Table + shadcn `table` already chosen |
| Timeline | ReUI | https://reui.io/ | Radix | Needs porting | activity.md | 2 | |
| Agent activity / AI chat block | ReUI | https://reui.io/ | Radix | Needs porting | The one "AI is working" treatment | 1 | Reference for pacing and copy only, keep the actual build small |
| Stats block | ReUI | https://reui.io/ | Radix | Needs porting | HealthStrip reference | 1 | Reference only, HealthStrip is plain markup in components.md |
| Border beam | Magic UI | https://magicui.design/ | motion (unconfirmed which fork) | Headless-safe (no Radix seen) | The one "AI is working" treatment | 1 | This is the marketing-effect exception the brief allows; don't reuse the animation vocabulary elsewhere |
| File tree (community component) | Magic UI | https://magicui.design/ | Unconfirmed | Headless-safe (unconfirmed) | package.md (Files browser) | 2 | Verify what it's built on before adopting, community components vary |
| Signup form pattern | Aceternity UI | https://ui.aceternity.com/components | Framer Motion, Tailwind | Headless-safe (no Radix dependency seen) | Sign-in page | 1 | Effects allowed here only |
| Multi-step loader | Aceternity UI | https://ui.aceternity.com/components | Framer Motion, Tailwind | Headless-safe | The one "AI is working" treatment | 1 | Pick one of Magic UI's beam or this, not both |
| Empty content blocks | HyperUI | https://www.hyperui.dev/ | Plain Tailwind | Headless-safe | EmptyState on content-inbox.md and others | 1 | MIT, copy-paste markup, no JS dependency at all |
| Details list markup | HyperUI | https://www.hyperui.dev/ | Plain Tailwind | Headless-safe | Item / list row reference | 1 | Reference only |
| Login block (login-03, login-04) | shadcn/ui blocks | https://ui.shadcn.com/blocks | Base UI (first-party) | Works as is | Sign-in page | 1 | `npx shadcn add login-03`; first-party, no porting, no license question |
| Dashboard block (dashboard-01) | shadcn/ui blocks | https://ui.shadcn.com/blocks | Base UI (first-party) | Works as is | rfps-portfolio.md | 2 | |
| Sidebar block (sidebar-07) | shadcn/ui blocks | https://ui.shadcn.com/blocks | Base UI (first-party) | Works as is | AppShell rail reference | 1 | Reference only, AppShell is already spec'd |
| Area / bar chart | shadcn/ui charts | https://ui.shadcn.com/charts | Recharts | Headless (Recharts has no Radix/Base UI dependency) | A future reports page (not yet spec'd) | 2 | components.md already declined Recharts for the Wave 1 HealthStrip; this is only for a real time-series page if one gets added |
| KPI cards | Tremor Blocks | https://blocks.tremor.so/ | Tailwind, Tremor's own components | Headless-safe (no Radix mentioned) | HealthStrip reference | 1 | Now free and open source; reference only |
| Filterbar | Tremor Blocks | https://blocks.tremor.so/ | Tailwind | Headless-safe | FacetFilter reference | 1/2 | Reference only, FacetFilter is already spec'd on `popover` + `checkbox` + `command` |
| SortableList | Cult UI | https://www.cult-ui.com/docs/components/sortable-list | shadcn/ui (Radix generation) | Needs porting (unconfirmed drag library and Radix internals) | DecisionQueue reorder | 2 | Matches the Wave 2 "row reorder when an approval lands" motion note in components.md |

## Per-library detail

### 21st.dev
URL: https://21st.dev/. License: free registry with limited daily copies, paid membership for unlimited and premium templates. Install: shadcn CLI (components are published in shadcn registry format), or copy-paste, or an AI-agent copy-prompt flow. Built on: React, Tailwind, sits next to shadcn/ui primitives; it's a marketplace of many authors so each component's actual primitive varies.
Base UI verdict: check per component, it's an aggregator, not a single design system.
Worth drawing from: nothing specific confirmed this session, the fetched page only surfaced generic categories (heroes, pricing, buttons, inputs, dialogs). Treat it as a search index when a named need in components.md isn't covered elsewhere, and verify Base UI compatibility before installing any single item.
Skip: anything without a visible Base UI note; the marketplace model means quality and primitive choice both vary by author.

### Cult UI
URL: https://www.cult-ui.com/. License: unverified this session (site returned HTTP 429 on two fetch attempts; component names came from search results only). Install: shadcn CLI pattern, described as "Shadcn UI Components, Blocks & Templates." Built on: shadcn/ui generation, which for a library this age likely means Radix underneath rather than Base UI.
Base UI verdict: needs porting, unconfirmed which Radix primitives per component.
Worth drawing from: SortableList, for the Wave 2 "row reorder when an approval lands" behavior on DecisionQueue.
Skip: TextureCard, MinimalCard, TextureButton, Expandable, the texture and neumorphic surface treatments don't fit the flat, dense feel this app wants.

### Animata
URL: https://animata.design/. License: MIT, free, copy-paste only ("no npm install, nothing to update"). Install: copy-paste. Built on: unconfirmed per-component, framework-agnostic React.
Base UI verdict: headless-safe by construction (no primitive library named), but treat each component as its own small island of code to review.
Worth drawing from: nothing strong for this app. Its list, card and skeleton categories duplicate what components.md already covers via `item` and `skeleton`.
Skip: the whole library leans decorative (bento grids, floating buttons, text animations, widgets); already excluded in components.md as "not browsed" and this session's browse confirms it's marketing-shaped, not product-shaped.

### Magic UI
URL: https://magicui.design/. License: freemium, open-source core, paid Pro templates. Install: shadcn CLI registry, `npx shadcn add @magicui/<component>`. Built on: unconfirmed animation library per component (component names suggest a Framer Motion/motion lineage).
Base UI verdict: headless-safe where confirmed, but not verified line by line this session.
Worth drawing from: a beam or shimmer effect (Border Beam) for the one allowed "AI is working" treatment; the community File Tree component as a reference for the Package > Files browser (Wave 2), verify what it's built on before adopting.
Skip: everything else, this is a landing-page and marketing-effects library by its own description ("designed for building beautiful landing pages"), which is exactly what components.md already excludes from tables, forms and review screens.

### Aceternity UI
URL: https://ui.aceternity.com/components. License: unconfirmed (not stated on the fetched page). Install: copy-paste only. Built on: Framer Motion and Tailwind, shadcn-compatible structure.
Base UI verdict: headless-safe, no Radix dependency observed.
Worth drawing from: the Multi-Step Loader for the "AI is working" treatment (pick this or Magic UI's Border Beam, not both), and the Signup component as a reference for the sign-in page, where effects are explicitly allowed.
Skip: backgrounds, 3D cards, parallax, cursor effects, the bulk of the catalog. Already flagged in components.md as sign-in/empty-state only.

### React Bits
URL: https://reactbits.dev/ (docs at https://www.reactbits.dev/get-started/installation, found via search since the live site didn't return readable content to WebFetch). License: MIT + Commons Clause, with a paid Pro tier. Install: copy the source by hand or pull with a CLI, no npm dependency. Built on: components use ogl, GSAP, and plain CSS or Tailwind directly, no shared react-bits runtime dependency and no Radix.
Base UI verdict: headless-safe.
Worth drawing from: a background or text effect for the sign-in page only, nothing else confirmed.
Skip: this is animated backgrounds and text effects almost entirely; components.md already notes it wasn't needed for anything on the build list.

### HyperUI
URL: https://www.hyperui.dev/. License: MIT, free and open source. Install: copy-paste Tailwind markup. Built on: plain Tailwind CSS, no JavaScript framework.
Base UI verdict: headless-safe, there's no primitive underneath to port.
Worth drawing from: the "Empty Content" application-UI category as a direct match for `EmptyState` on content-inbox.md and other empty lists; "Details List" markup as an `Item` row reference.
Skip: its marketing blocks (announcements, banners, CTAs) and neobrutalism style set, wrong visual language for this app.

### Motion Primitives (motion-primitives.com)
URL: https://motion-primitives.com/. License: open source core, paid "Advanced" tier at pro.motion-primitives.com. Install: copy-paste, described as "easy copy-paste"; no shadcn CLI registry URL confirmed on the fetched page. Built on: unconfirmed on the page itself, but the name and component list (Text Scramble, Text Effect) point to the `motion` package, which components.md already plans to adopt in Wave 2.
Base UI verdict: headless-safe, assuming the `motion` dependency, no Radix reference found.
Worth drawing from: nothing specific enough to name a component confidently this session; worth a second pass once Wave 2's `motion`/`LazyMotion` package lands, for the row-reorder and queue-exit animations components.md already scopes.
Skip: text-effect components, not appropriate for work screens.

### shadcn/ui blocks (ui.shadcn.com/blocks)
URL: https://ui.shadcn.com/blocks. License: open source, part of shadcn/ui itself. Install: `npx shadcn add <block-name>`, for example `dashboard-01`. Built on: first-party shadcn/ui, base-nova style, native Base UI.
Base UI verdict: works as is, no porting, this is the canonical source.
Worth drawing from: `login-03` or `login-04` for the sign-in page; `dashboard-01` for rfps-portfolio.md (Wave 2); `sidebar-07` as a second reference for AppShell's rail (already spec'd in components.md, this is just a comparison point).
Skip: nothing, this should be the first stop before any third-party library, per the how-to-use rule above.

### shadcn/ui charts (ui.shadcn.com/charts)
URL: https://ui.shadcn.com/charts. License: open source. Install: copy-paste. Built on: Recharts.
Base UI verdict: not applicable, Recharts is a charting library, not a UI primitive; no Radix or Base UI dependency.
Worth drawing from: area, bar, line, pie, radar and radial chart patterns, only if a future reports page needs real time series. components.md already declined Recharts for the Wave 1 HealthStrip (four numbers and three bar meters, CSS covers it), and no page spec in `pages/README.md` currently calls for a chart page.
Skip: everything, for Wave 1 and Wave 2 as currently scoped.

### Origin UI / coss.com
URL: https://originui.com/ redirects (301) to https://coss.com/ui. License: unconfirmed (GitHub repo referenced, 10.6k stars, no license text seen on the fetched page). Install: unconfirmed exact command this session, GitHub-based. Built on: Base UI, explicitly, the site's own description is "a new, modern UI component library built on top of Base UI."
Base UI verdict: works as is. This is the single most relevant find in this pass: Origin UI has rebuilt itself on Base UI (the same foundation as base-nova) and ships roughly 60 component families across form controls, data display, navigation, feedback, dialogs, and selection.
Worth drawing from: Combobox/Autocomplete as a second opinion on the owner and SME picker; Segmented Control against the ToggleGroup-as-links pattern; Meter and OTP Field as native references. Check its license and exact install path before pulling anything in.
Skip: nothing ruled out yet, this deserves a closer look in a follow-up pass since it wasn't in the required list and only came up through the redirect.

### Kibo UI
URL: https://www.kibo-ui.com/. License: free and open source, forever. Install: shadcn CLI registry, `npx kibo-ui add <component>`. Built on: Radix UI primitives, Tailwind, Lucide icons.
Base UI verdict: needs porting, Radix is the explicit primitive layer; check which Radix package backs each component before adopting (this session didn't confirm per-component).
Worth drawing from: Kanban (decide.md Plan sub-view, Wave 2), Dropzone (package.md Files upload, Wave 2), Tree (requirements hierarchy on package.md, Wave 2), List as a row-anatomy reference for QueueItem and LibraryCard.
Skip: its landing-page blocks (Hero, Pricing, FAQ, Team), and its Kanban/Gantt if the eventual page doesn't need drag-reorder at all, that's real Radix DnD surface to maintain.

### ReUI
URL: https://reui.io/. License: free and premium tiers, positions itself for "design-forward shadcn/ui" and MCP access for agents. Install: shadcn CLI registry, copy-paste for free components, or its own MCP server. Built on: Radix UI primitives, Tailwind, plus integrations with React Hook Form, TanStack Table and Recharts.
Base UI verdict: needs porting, Radix is named directly.
Worth drawing from: its Data Grid category (virtualization, grouping, filtering already built) as a comparison against the TanStack Table + shadcn `table` approach components.md already committed to; Timeline for activity.md (Wave 2); its AI Chat / Agent Activity blocks as a pacing reference for the one "AI is working" treatment; Stats blocks as a HealthStrip reference.
Skip: its eCommerce and Marketing block sets, not relevant here.

### shadcnblocks.com
URL: https://www.shadcnblocks.com/. License: free basic tier (login required), paid Pro ($149 lifetime, 2,104+ components), Premium ($299), Elite ($399). Install: shadcn CLI, a shadcn MCP server, an IDE extension, or a visual browser app. Built on: buyer's choice at generation time, Radix UI ("most battle-tested"), Base UI (the MUI team's, "new projects default"), or React Aria (beta).
Base UI verdict: works as is when Base UI is explicitly selected; confirm the selection before installing, since Radix is still the site's long-standing default for older blocks.
Worth drawing from: its Data Table category (32 blocks) for content-home.md and package/requirements tables; Application Shell and Dashboard categories as references, not replacements, for AppShell and rfps-portfolio.md.
Skip: its large Marketing/Content and E-commerce sets (Hero, Feature, Pricing, Testimonial, Shopping Cart), and don't buy a paid tier before confirming Base UI output quality on a sample block.

### Tremor blocks (blocks.tremor.so)
URL: https://blocks.tremor.so/. License: now free and open source (the fetched page states this explicitly, a change from Tremor's earlier paid-block model that components.md's "not adopted" note above still reflects for the core charting library). Install: copy-paste. Built on: Tremor's own component set plus Tailwind; no Radix or Recharts named on the fetched page.
Base UI verdict: headless-safe as far as this session could confirm, worth a per-component check before relying on that.
Worth drawing from: KPI Cards as a HealthStrip reference; Filterbar as a FacetFilter reference; its Page Shells and application-page categories (Billing & Usage, User Management) as layout references for Wave 2 pages, not as adopted code.
Skip: full application-page templates (Onboarding & Feed, Report Pages), too far from this app's IA to reuse wholesale.

## From the arsenal spreadsheet, considered and not pursued

Read from `~/Downloads/Connor_Visual_Development_Arsenal 2.xlsx`, sheet "Master Arsenal" (101 rows, read-only). The "Coded UI & Product Visuals" category holds the UI-component-relevant rows; everything else in the sheet (Web Motion, Shaders, 3D Assets, Video/Music libraries, Type/Icons, Inspiration sites) is not a UI component or block library and is out of scope for this index.

- **CodedVisuals** (https://codedvisuals.com/): coded animated marketing visuals (React, Motion, shadcn styling), explicitly for landing pages, not product screens. Skip.
- **Uiverse** (https://uiverse.io/): could not reach, the site returned HTTP 403 to WebFetch. The arsenal sheet describes it as community CSS/Tailwind snippets (buttons, checkboxes, loaders); unverified beyond that, treat as decorative, not a product-UI source.
- **Hover.dev** (https://www.hover.dev/): React, Tailwind, Framer Motion, but by its own description targets "marketing-focused websites and landing pages," not dense product interfaces. Skip.
- **Inspira UI** (https://inspira-ui.com/): Vue and Nuxt only (shadcn-vue, @vueuse/motion), wrong framework for a Next.js/React 19 app. Skip.
- **Float UI** (https://floatui.com/): Tailwind marketing templates and page sections, no data tables, forms, or dashboard patterns shown. Skip.

The libraries required by the brief that also appear in the arsenal sheet (21st.dev, Aceternity UI, Magic UI, React Bits, Animata, Cult UI, Motion Primitives, HyperUI) are covered in the per-library sections above rather than repeated here.

## Porting notes

Confirmed from Base UI's own documentation (base-ui.com, via its composition and `useRender` pages) and cross-checked against the already-verified pairings in `components.md` (checked 2026-09-22, `npx shadcn view <item>` per component):

- **Radix `asChild` prop -> Base UI `render` prop.** Radix's Slot-based `asChild` delegates rendering to a child element; Base UI instead takes a `render` prop (backed by the `useRender` hook) to swap the rendered element or component. This is the one structural difference that touches nearly every composed component.
- **Radix Dialog -> Base UI Dialog.** Same concept, `render`-based trigger/content composition instead of `asChild`.
- **Radix Popover -> Base UI Popover.** Same shape; components.md already lists `popover` as native.
- **Radix DropdownMenu / ContextMenu -> Base UI Menu / ContextMenu.** components.md maps both directly.
- **Radix Tooltip -> Base UI Tooltip.** Direct native mapping per components.md.
- **Radix Tabs -> Base UI Tabs.** Direct native mapping; Base UI's roving focus and keyboard arrows are built in.
- **Radix RadioGroup / Checkbox / Switch -> Base UI equivalents.** Direct native mappings per components.md.
- **Radix ScrollArea -> Base UI Scroll Area.** Direct native mapping.
- Base UI intentionally kept its API close to Radix's to ease this migration, per its own docs; the practical porting work on a Radix-based component from Kibo UI, ReUI, Cult UI, or an older shadcnblocks.com block is almost always: swap `asChild` for `render`, then re-check the specific primitive name against the native list in `components.md` section 1 before writing new wrapper code.

## Coverage note

Every URL above was either opened directly with a fetch tool this session or, where noted (React Bits' live site, the Radix-to-Base-UI migration mapping, Cult UI's component names after two 429s), pulled from a page found through search and marked as such in the relevant section. Nothing here is from memory alone; anything not opened is called out as unverified in place.
