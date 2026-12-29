# Type

Pattern file under [DESIGN.md](../../DESIGN.md) v3 (D-295). DESIGN.md rule 9 and foundations, Type. Sizes are in [foundations.md](../foundations.md). The text below moved from DESIGN.md v2 word for word, with the v2 rule numbers kept in brackets (a "rule N" inside the moved text is v2's numbering; DESIGN.md section 7 maps it); where an approved ruling changes it, a **Changing** line says what changes and which PR lands it. Until that PR merges, the app follows the text as written. Where this file and DESIGN.md disagree, DESIGN.md wins and this file is fixed.

## Weight

- (v2 rule 8) **Weight.** Three weights. 400 for content and meta, table cells and confidence band words included; 500 for the labels of controls (buttons, tabs, the rail's items, pills, chips, tags and a menu's rows) and for the one title cell of a row or list item, the cell a person scans by; 600 for page, section and card titles and for a value that differs from its neighbours (an item waiting on a person, an overdue word, a number that disagrees). Never 500 on running text or any other table cell.
  - **Changing (D-288, PR 3):** an overdue word stops being a 600-weight value; late is the attention family's filled ink chip (`colour.md`). The other 600 uses stand.

## Typography

Geist for everything, Geist Mono for identifiers. Geist loads through `next/font/local` from the `geist` package (`variable: "--font-sans"`, see below); Geist Mono through `next/font/google` (`variable: "--font-mono"`, subsets `latin`). Both display `swap`.

- **Base size is 14 px** (`body`). Tables and lists use `table` (14/20, the same as `body` since PR 5); the Library's reading list sets its questions at `body` (Components › Reading list). Long answer bodies, library content and expert packets use `reading` (15/24) with a 68ch measure. **The reading face (Literata, `font-reading`) marks the words the buyer will read**: an answer body and its editor, a library entry's text, an expert's review packet, any redline, a compare card, a search snippet, an answer preview on Today, and the buyer's or answer's words quoted inside Ask. A person's own quoted words on the record (a decision rationale, a team note) take the reading face too, inside a quote bar. Everything else (labels, questions, tables, buttons, the app around the words, Ask's own prose) stays Geist. Buyer words always take the pair `font-reading text-reading`: `text-reading` is only a size, so it never marks the words on its own, and the face never switches at a viewport breakpoint or at the edit boundary (an editor keeps the face of what it edits). Literata was picked against Newsreader, Source Serif 4 and Spectral for the largest x-height at 15px (0.505em, closest to Geist's 0.527), so the two sit together without a size jump.
- **Three weights (rule 8):** 400 for content, table cells and confidence band words included; 500 for the labels of controls and a row's one title cell; 600 for titles and for a value that differs from its neighbours.
- **Page titles are 28 px** (`page-title`; an RFP's name 22, `rfp-title`). There's no larger heading on a work screen; section titles are `title-sm` (16) and a card's title in its header band is `table` at 600 (rule 15). KPI numbers use `figure` (28) and the Insights tiles `figure-lg` (30, rule 18). The Overview sets the recorded decision (or the outcome, once closed) at `figure-lg`, signed with the person's avatar, name and date: one figure-size word per page, and never a suggestion from Signet; with none recorded the slot reads "Not yet recorded".
  - **Changed (D-292, PR 5 and PR 6):** type is set by role. A `lead` role (24/30 on a desktop, 21/27 on a phone) carries a screen's lead; `figure-lg` is for Insights tiles only; the recorded decision is a signed line. The desktop scale landed in PR 5 and the phone ramp and roles in PR 6 (below). Still to come: the reading size grows to 16/26 only on a library entry page, the Document and the expert page (their page PRs).
- **Tabular figures only where numbers align:** numeric table cells, counts, money, scores and dates in columns. Don't set `tnum` on body text: it widens Geist's and Inter's hyphens.
- **Mono** (`code`) sets requirement labels in tables ("4.01"), source locators ("row 12", "p. 77"), hashes, run ids and solicitation numbers when they stand alone. It never sets prose.
- **Case.** Sentence case for every label, button, heading and column header. No uppercase column headers, no letter-spaced small caps. Group labels in the rail are the one 12 px `label-xs` exception, still in sentence case.

## Since D-292 (PR 2)

- Geist loads from Vercel's own build (`geist` 1.4.2, `next/font/local`) with `ss05` on, so the capital I carries bars in running text and labels ("Il", "I-9", "Section II"); titles from 18 px up keep the plain I, and Geist Mono keeps its own glyphs.
- Every field is 16 px on touch (`pointer: coarse`), so Safari on a phone never zooms the page when a field takes focus.
- Avatar initials are never under 10 px, semibold, with the name beside them or in their label.

## Since D-292 (PR 5)

- The desktop scale: content (`table`, `body`) 14/20, `meta` 13/18, `label-xs` (caption) 12/16, page titles 28/34. `rfp-title` stays 22.
- **Control role.** `text-control` (13/18) sets the label of a control on chrome: `Button`, tabs, toggles, a select's trigger and items, menu items and the rail's items. Fields keep the content size (what a person types is content). A control a page builds by hand takes `text-control` too (PR 6: facet menus, Today's facet chips, the error page's button).

## Since D-292 (PR 6)

- **The phone ramp.** Under 40rem (a phone, as `max-sm` and `use-phone.ts` mean it) the scale itself steps up: content (`table`, `body`) 15/22, `control` and `meta` 14/20, `title-sm` 17/24, `page-title` 26/32. The caption (12/16), the reading size, the RFP's name, the lead (which has its own `lead-sm`) and the figures keep their desktop values. A narrow pane on a desktop stays desktop. No part sets a phone size of its own; the values are in foundations.md (Type on a phone).
- **Roles.** `src/lib/design/roles.ts` names the roles a part takes instead of picking a size, a weight and a grey: `caption`, `meta`, `count`, `label`, `value`, `content`, `control`, `section`, `page`. A new part takes a role.
- **Grey is for labels.** The words that name a value are grey (`label`); the value a person came for (a due date, an owner, a setting's state, the issuer two records are compared on) is ink (`value`). A setting row's value is ink.
- **The count line is `meta`** everywhere: under a page title, over a list, in a toolbar (X-12).
- **A side card's first line** is a value at `table` 600, unless it is the page's lead (X-12).
- **Nothing under 12 px** but avatar initials at 10 px semibold, with the name beside them. `type-scale.test.ts` fails any other size under 12 and any size typed in rem or em.
- **The Library list's preview** is Literata at 14/22 (C7): one step under the question, on a phone too, where the question is 15. Elsewhere buyer words keep the pair `font-reading text-reading`.
- **Design shots print the numbers**: per page, the distinct styles, the share of characters at 13 px or less and at 12 px or less, the share in grey, and how far down the first row and the primary act sit (`metrics.json` beside the shots). A PR that makes one worse says why.

## Since D-292 (PR 4)

- **Lead role.** `text-lead` (24/30) carries a screen's lead, the answer to "what needs me here?"; on a phone or a narrow pane `text-lead-sm` (21/27). Overview's move is the first to use it.
- **Counts beside a lead** take `figure-sm` (22/28), a step under the lead. `figure` (28) stays where no lead competes; `figure-lg` (30) is for Insights tiles only.
