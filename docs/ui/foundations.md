# Foundations

Token values for [DESIGN.md](../DESIGN.md) v3 (D-295). `src/app/globals.css` is the source the app reads. Until the generator lands (the tokens PR, PR 2 of the UI plan), this file is kept by hand and was moved here from DESIGN.md v2's front matter, Themes, Shapes and Iconography sections word for word; a PR that changes a token in `globals.css` changes it here too.

## Tokens (v2 front matter)

```yaml
version: alpha
name: Signet
description: Design language for Signet (formerly TSI RFX), the answer library and RFP workflow tool used by TSI's RFP team. Light theme is the default; dark values are in the Themes table.
colors:
  gray-0: oklch(1 0 0)
  gray-25: oklch(0.988 0.002 257)
  gray-50: oklch(0.975 0.003 257)
  gray-100: oklch(0.955 0.004 257)
  gray-200: oklch(0.925 0.006 257)
  gray-300: oklch(0.87 0.008 257)
  gray-400: oklch(0.72 0.012 257)
  gray-500: oklch(0.54 0.015 257)
  gray-600: oklch(0.47 0.018 257)
  gray-700: oklch(0.37 0.022 257)
  gray-800: oklch(0.28 0.03 257)
  gray-900: oklch(0.21 0.04 257)
  ink: oklch(0.235 0.075 257)
  blue-50: oklch(0.97 0.013 256)
  blue-100: oklch(0.935 0.04 256)
  blue-500: oklch(0.66 0.165 256)
  blue-600: oklch(0.55 0.19 258)
  blue-700: oklch(0.48 0.18 259)
  canvas: oklch(0.965 0.005 257)
  paper: oklch(0.93 0.006 257)
  background: "{colors.canvas}"
  surface: "{colors.gray-0}"
  surface-subtle: "{colors.gray-50}"
  surface-hover: "{colors.gray-100}"
  surface-selected: "{colors.blue-50}"
  border: oklch(0.905 0.007 257)
  divider: oklch(0.94 0.005 257)
  border-strong: "{colors.gray-300}"
  text: "{colors.gray-900}"
  text-secondary: "{colors.gray-600}"
  text-tertiary: "{colors.gray-500}"
  primary: "{colors.ink}"
  primary-hover: oklch(0.3 0.08 257)
  on-primary: "{colors.gray-0}"
  link: "{colors.blue-600}"
  focus: oklch(0.6 0.18 257)
  selection: "{colors.blue-100}"
  blue-soft: oklch(0.95 0.024 256)
  blue-text: "{colors.blue-700}"
  on-you-chip: "{colors.gray-0}"
  activity: "{colors.blue-600}"
  gov-supports: oklch(0.5 0.13 150)
  gov-supports-bg: oklch(0.965 0.035 150)
  gov-supports-border: oklch(0.83 0.08 150)
  gov-unverified: oklch(0.53 0.12 65)
  gov-unverified-bg: oklch(0.97 0.03 85)
  gov-unverified-border: oklch(0.85 0.09 80)
  gov-contradicts: oklch(0.52 0.19 27)
  gov-contradicts-bg: oklch(0.965 0.013 20)
  gov-contradicts-border: oklch(0.84 0.08 27)
  gov-blocked: oklch(0.3 0.09 27)
  on-gov-blocked: oklch(1 0 0)
  gov-neutral: "{colors.gray-600}"
  gov-neutral-bg: "{colors.gray-100}"
  gov-neutral-border: "{colors.gray-300}"
  id-violet: oklch(0.47 0.13 290)
  id-violet-bg: oklch(0.955 0.023 290)
  id-violet-dot: oklch(0.62 0.13 290)
  id-teal: oklch(0.47 0.08 195)
  id-teal-bg: oklch(0.955 0.03 195)
  id-teal-dot: oklch(0.62 0.1 195)
  id-orchid: oklch(0.47 0.13 335)
  id-orchid-bg: oklch(0.955 0.03 335)
  id-orchid-dot: oklch(0.62 0.13 335)
  id-cyan: oklch(0.47 0.09 225)
  id-cyan-bg: oklch(0.955 0.029 225)
  id-cyan-dot: oklch(0.62 0.11 225)
  id-slate: oklch(0.47 0.03 257)
  id-slate-bg: oklch(0.955 0.008 257)
  id-slate-dot: oklch(0.62 0.03 257)
typography:
  sans:
    fontFamily: Geist
  mono:
    fontFamily: Geist Mono
  label-xs:
    fontFamily: Geist
    fontSize: 11px
    lineHeight: 14px
    fontWeight: 500
  meta:
    fontFamily: Geist
    fontSize: 12px
    lineHeight: 16px
    fontWeight: 400
  table:
    fontFamily: Geist
    fontSize: 13px
    lineHeight: 18px
    fontWeight: 400
  body:
    fontFamily: Geist
    fontSize: 14px
    lineHeight: 20px
    fontWeight: 400
  reading:
    fontFamily: Literata
    fontSize: 15px
    lineHeight: 24px
    fontWeight: 400
  title-sm:
    fontFamily: Geist
    fontSize: 16px
    lineHeight: 22px
    fontWeight: 600
  title:
    fontFamily: Geist
    fontSize: 18px
    lineHeight: 24px
    fontWeight: 600
    letterSpacing: -0.005em
  rfp-title:
    fontFamily: Geist
    fontSize: 22px
    lineHeight: 28px
    fontWeight: 600
    letterSpacing: -0.01em
  page-title:
    fontFamily: Geist
    fontSize: 24px
    lineHeight: 30px
    fontWeight: 600
    letterSpacing: -0.015em
  figure:
    fontFamily: Geist
    fontSize: 28px
    lineHeight: 32px
    fontWeight: 600
    letterSpacing: -0.01em
    fontFeature: '"tnum"'
  figure-lg:
    fontFamily: Geist
    fontSize: 30px
    lineHeight: 36px
    fontWeight: 600
    letterSpacing: -0.015em
    fontFeature: '"tnum"'
  code:
    fontFamily: Geist Mono
    fontSize: 12px
    lineHeight: 16px
    fontWeight: 400
rounded:
  xs: 4px
  sm: 7px
  md: 12px
  lg: 16px
  full: 9999px
spacing:
  "0": 0px
  "1": 4px
  "1h": 6px
  "2": 8px
  "3": 12px
  "4": 16px
  "5": 20px
  "6": 24px
  "8": 32px
  "10": 40px
  "12": 48px
  row: 36px
  row-compact: 28px
  control: 32px
  control-compact: 28px
  rail: 216px
  shell-inset: 8px
  gutter: 28px
  card-gap: 16px
  section-gap: 40px
  content-max: 1200px
  side-column: 330px
  rail-collapsed: 52px
  topbar: 44px
  evidence-panel: 400px
  measure: 68ch
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.sm}"
    height: 32px
    padding: 10px
    typography: "{typography.table}"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    height: 32px
    padding: 10px
  button-ghost:
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.sm}"
    height: 32px
  chip-gov-supports:
    backgroundColor: "{colors.gov-supports-bg}"
    textColor: "{colors.gov-supports}"
    rounded: "{rounded.xs}"
    height: 20px
  chip-gov-unverified:
    backgroundColor: "{colors.gov-unverified-bg}"
    textColor: "{colors.gov-unverified}"
    rounded: "{rounded.xs}"
    height: 20px
  chip-gov-contradicts:
    backgroundColor: "{colors.gov-contradicts-bg}"
    textColor: "{colors.gov-contradicts}"
    rounded: "{rounded.xs}"
    height: 20px
  chip-gov-blocked:
    backgroundColor: "{colors.gov-blocked}"
    textColor: "{colors.on-gov-blocked}"
    rounded: "{rounded.xs}"
    height: 20px
  chip-gov-neutral:
    backgroundColor: "{colors.gov-neutral-bg}"
    textColor: "{colors.gov-neutral}"
    rounded: "{rounded.xs}"
    height: 20px
  state-pill:
    backgroundColor: "{colors.gray-100}"
    textColor: "{colors.gray-700}"
    rounded: "{rounded.full}"
    height: 20px
  state-pill-mine:
    backgroundColor: "{colors.blue-50}"
    textColor: "{colors.blue-700}"
  table-row:
    height: "{spacing.row}"
    typography: "{typography.table}"
  table-row-compact:
    height: "{spacing.row-compact}"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    height: 32px
  panel:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.md}"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.md}"
  card-header:
    backgroundColor: "{colors.surface-subtle}"
    typography: "{typography.table}"
  identity-tag:
    rounded: "{rounded.sm}"
    height: 22px
    typography: "{typography.meta}"
  icon-tile:
    rounded: "{rounded.sm}"
    size: 30px
  evidence-panel:
    backgroundColor: "{colors.surface}"
    width: "{spacing.evidence-panel}"
  rail:
    backgroundColor: "{colors.canvas}"
    width: "{spacing.rail}"
```

## Themes

Light is the default. Dark is built under `:root[data-theme="dark"]` in `src/app/globals.css`, with dark values for every token a component can reach (primitives, shadows, chart and data colors, diffs, governance, focus, selection). The theme menu in the rail footer offers System, Light and Dark and saves the choice per browser; an inline script in the root layout sets `data-theme` before first paint and follows `prefers-color-scheme` while the choice is System.

**The browser's own bars match the window's edge (D-230).** On a phone the work panel runs edge to edge, so the page behind the status bar and Safari's toolbar is the surface, not the canvas, and the `theme-color` tag says the same; from 1,024 px up it is the canvas, where the panel sits inset. The tag follows the theme menu, not only the OS (`EDGE_COLOR` in `src/components/shell/theme.ts`). A page that stands on the canvas at every width (sign-in, a review link) keeps the canvas.

| Token | Light | Dark |
|---|---|---|
| canvas (background) | oklch(0.965 0.005 257) | oklch(0.15 0.01 257) |
| paper | oklch(0.93 0.006 257) | oklch(0.24 0.014 257) |
| surface | oklch(1 0 0) | oklch(0.2 0.014 257) |
| surface-subtle | oklch(0.975 0.003 257) | oklch(0.225 0.014 257) |
| surface-hover | oklch(0.955 0.004 257) | oklch(0.25 0.016 257) |
| surface-selected | oklch(0.97 0.013 256) | oklch(0.29 0.05 258) |
| border | oklch(0.905 0.007 257) | oklch(0.3 0.016 257) |
| divider | oklch(0.94 0.005 257) | oklch(0.26 0.014 257) |
| border-strong | oklch(0.87 0.008 257) | oklch(0.37 0.018 257) |
| input (field, radio and checkbox edge) | border-strong | oklch(0.5 0.016 257), 3:1 on the card |
| text | oklch(0.21 0.04 257) | oklch(0.95 0.005 257) |
| text-secondary | oklch(0.47 0.018 257) | oklch(0.75 0.012 257) |
| text-tertiary | oklch(0.54 0.015 257) | oklch(0.66 0.014 257) |
| primary | oklch(0.235 0.075 257) | oklch(0.93 0.01 257) |
| on-primary | oklch(1 0 0) | oklch(0.2 0.03 257) |
| link, activity | oklch(0.55 0.19 258) | oklch(0.74 0.13 255) |
| focus | oklch(0.6 0.18 257) | oklch(0.7 0.15 256) |
| blue-soft | oklch(0.95 0.024 256) | oklch(0.3 0.06 258) |
| id-* / bg / dot (h = 290, 195, 335, 225; slate 257 at low chroma) | oklch(0.47 0.08–0.13 h) / oklch(0.955 0.023–0.03 h) / oklch(0.62 0.10–0.13 h) | oklch(0.84 0.08 h) / oklch(0.3 0.05 h) / oklch(0.7 0.1 h) |
| gov-supports / bg | oklch(0.5 0.13 150) / oklch(0.965 0.035 150) | oklch(0.78 0.14 150) / oklch(0.27 0.05 150) |
| gov-unverified / bg | oklch(0.53 0.12 65) / oklch(0.97 0.03 85) | oklch(0.82 0.13 80) / oklch(0.28 0.05 75) |
| gov-contradicts / bg | oklch(0.52 0.19 27) / oklch(0.965 0.013 20) | oklch(0.74 0.15 27) / oklch(0.27 0.06 27) |
| gov-blocked / on | oklch(0.3 0.09 27) / white | oklch(0.62 0.2 27) / oklch(0.15 0.02 27) |

In dark, the primary button inverts to near-white with dark text, and the blocked slab becomes a bright red slab with dark text, so the hard stop stays the loudest thing on screen.

## Shapes

`xs` 4 px for chips and kbd hints, `sm` 7 px for buttons, inputs, segments, tags and icon tiles, `md` 12 px for the work panel, cards and popovers, `lg` 16 px for dialogs and the command palette, `full` for state pills, avatars and Ask's Send and Stop. Ask's Send and Stop are the only round buttons, and only inside Ask's own fields: a 32 px circle inset 4 px in Today's 40 px pill and 6 px from the dock composer's corner (the field keeps its 16 px corners), ink once there are words, a quiet grey circle until then (a press still puts the person in the field), its hit area 40 px on a phone (D-275). Its arrow lifts out once on a press that starts a turn, never on Send next, and not under reduced motion. Signet's one-colour mark leads Today's pill only; the dock composer doesn't repeat it, since the panel's title wears it. A shape inside another takes the outer radius minus the padding between them, so nested corners run parallel, and never less than `xs` (4 px). Don't mix a rounded panel with a square one in the same view.

## Iconography

Lucide only (already installed), 16 px in the UI, 14 px inside chips and dense rows, and 12 px only inline with meta-size text (a sort arrow, a late clock, a trailing chevron), stroke 2, `currentColor`. A glyph inside a filled 16 px step or checkbox may use stroke 3 so it reads at that size. An icon never stands alone as a meaning carrier except in the collapsed rail, where every icon has a tooltip and an accessible name. A place and a kind of work each own one icon, drawn in an icon tile (22, 26 or 30 px, `rounded.sm`, its identity hue's `-bg` with the icon in its hue) beside its words; the tile is a landmark, not a verdict. Activity rows lead with the actor's avatar or the event's icon; a properties block leads each line with a 14 px tertiary icon. One icon per concept: `circle-check` supports, `circle-dashed` unverified, `circle-x` contradicts, `octagon-x` blocked, `loader-circle` running, `panel-right` evidence, `scale` policy and decisions.

## Components borrowed from libraries

Borrowed components (shadcn, AI Elements) are copied in with their licence header and made ours before they ship: the type scale, `font-medium` only on a control's label, `focus-visible:focus-ring`, Base UI in place of Radix, and its motion onto the dur tokens, no spring.
