# Buttons, keys and form fields

Pattern file under [DESIGN.md](../../DESIGN.md) v3 (D-295). DESIGN.md rule 7. The text below moved from DESIGN.md v2 word for word, with the v2 rule numbers kept in brackets (a "rule N" inside the moved text is v2's numbering; DESIGN.md section 7 maps it); where an approved ruling changes it, a **Changing** line says what changes and which PR lands it. Until that PR merges, the app follows the text as written. Where this file and DESIGN.md disagree, DESIGN.md wins and this file is fixed.

## Acts

- (v2 rule 9) **Submit and confirm buttons.** Never disabled and never hidden for missing input. At rest the button stands alone. Pressed early (a click or ⌘↵), the form is not sent: one line beside the button (under it where the bar wraps) says what is missing as a `FormError`, the field is marked `aria-invalid` and takes focus, and the line clears when the input is complete.
- (v2 rule 10) **Buttons.** Primary (ink), secondary (bordered), ghost. One primary and at most one secondary per region; further acts go in the region's More menu. Labels are verbs plus objects. An act has one name and, per region, one entry. Destructive acts are secondary buttons that open a confirmation naming the consequence. A page's primary is its own act: while that act is blocked the primary stays and its press names what is missing (rule 9), and the route to the blocker is a link, never a primary that navigates away. One exception: an always-human act that a written condition can carry past its blockers (Authorize submission) stays pressable but drops to secondary, with no ⌘↵, and a line beside it says how to go past them; it becomes the primary again once nothing blocks.
    `PageHeader` takes `primary`, `secondary` and `more` (the items of one `MoreMenu`) and `EmptyState` takes one act and one `secondary`, so neither can draw a third button. Which state of a view carries the ink primary (D-253):

    | View | Primary, and when | Secondary |
    |---|---|---|
    | Intake | Decide the oldest of N, always | New intake (Mailbox acts in More) |
    | Library › Entries | None: opening an entry is the act | Draft an answer (Add and Export in More) |
    | Triage › Files and checks | Confirm checks, until attested and again when files arrive after it | Confirm checks again, once attested |
    | Triage › Fields | Fill the missing ones, while any field is missing | None; confirming is per row |
    | Go/no-go summary | Make summary, until the first version exists | Refresh, after |
    | Submit › Exhibits | Upload files, while the RFP has none | Upload files in the toolbar once some exist |
    | Draft › Answers, no draft yet | Draft this answer | Write it yourself ("Ask an expert" is a quiet link in the acts row) |
    | Settings › Agents | Make key, once, on the New key card | None |
- (v2 rule 11) **Keyboard hints.** A `kbd` hint is drawn in four places only: the top bar's Search and Ask triggers, the one primary submit on a screen (⌘↵), the shortcuts sheet, and Tab on Ask's suggested text. Exactly one control on a screen shows ⌘↵. Every other shortcut, single letters and number keys included, still works, is named in its control's tooltip ("Draft this answer · D") and is listed in ?. No key rows or key sentences on a page.

## Buttons

Rules 9 to 11. Primary (ink), secondary (bordered), ghost. One primary and at most one secondary per region; further acts go in the region's More menu. Labels are verbs plus objects. A `kbd` hint shows only on the top bar's Search and Ask, the screen's one primary submit (⌘↵) and the shortcuts sheet; every other key is named in its control's tooltip and listed in ?. Destructive acts are secondary buttons that open a confirmation naming the consequence.

## Form fields

A field with no marker is needed. Only a field a person may leave blank carries a marker: "(optional)" after its label, in secondary text, from `Optional` or `FormField`'s `optional` prop (`src/components/tsi/form-field.tsx`). Never "(required)", and never a label that swaps its words when the need changes. Help sits under the control and is its description (`aria-describedby`).

## Chips are not acts

The attention family's filled ink chip ("Late 2 days", D-288) is a mark, not a button: it never takes a press or a primary's place, and it differs from the blocked slab by its clock icon and its words. The blue "your next step" chip (D-289) is a link to the page that owns the act, never the act itself.
