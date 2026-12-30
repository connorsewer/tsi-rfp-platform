# How the app answers people

One model for keys, feedback, focus and Undo, so every screen behaves the same way. Decision D-100. Code: `src/lib/keys/`, `src/components/shell/keymap.tsx`, `src/components/shell/undo.tsx`, `src/components/ui/button.tsx`.

The rule under all of it: **the screen moves when the person acts, says what happened in one line, and leaves them where the next act is.**

## 1. Keys

### One listener, one order

`KeymapProvider` (root layout) is the only window `keydown` listener. Components say what their keys do with `useKeys`; they never add their own listener. A key goes to the first of these that wants it:

1. **The focused control.** Enter on a button, arrows in a radio group or list, typing in a field. It handles the key on the element and the keymap sees nothing.
2. **The open overlay.** A dialog, sheet, menu or list popup takes the keyboard. Only keys registered inside it run; the page and the shell stand down.
3. **Ask, while focus is in its panel** (`useKeys(..., { layer: "ask", within: panelRef })`, WO-ask step 1). Ask's own keys run first, and the page's and its regions' stand down, so Esc in Ask never closes something on the page behind it. The shell's keys still run.
4. **The region that holds focus** (`useKeys(..., { within: ref })`): a form, a list, an editor. Innermost first.
5. **The page.**
6. **Everywhere** (the shell).

Inside one layer, the binding mounted last wins. A binding returns `false` to pass a key on.

**Single keys never fire in a text field.** `⌘` chords and Esc do, so `⌘↵` records from inside a rationale box. `⌘↵` from a search or filter box does nothing.

**Inside a form, only the form's own single keys run** (its numbered choices), so a stray `J` can't carry the person away from half-made choices. A form's numbered choices are registered page-wide (`useKeys(..., { layer: "page", within: formRef })`), so they work before focus reaches the form, and they shadow the stage keys while the form is on screen.

### What each key means

A key means one thing across the app. Page-specific letters exist only where the page has an act of its own, and each is named in its control's tooltip ("Draft this answer · D") and listed in `?`. A `kbd` hint is drawn only on the top bar's Search and Ask, the screen's one primary submit (`⌘↵`), the `?` sheet and Tab on Ask's suggested text; one control per screen shows `⌘↵` (DESIGN.md rule 11, D-198).

| Key | Means | Where |
|---|---|---|
| `⌘K` | Search RFPs, answers and acts | Everywhere |
| `?` | The keys that work on this page | Everywhere |
| `[` | Collapse or expand the rail | Everywhere |
| `⌘\` | Evidence: open it, bring it in front of Ask, or close it from the front | Everywhere |
| `⌘J` | Ask: open it, bring it in front of Evidence, or close it from the front | Everywhere, with Ask on |
| `⌘⇧J` | Ask at full size, or back to the panel | Everywhere, with Ask on |
| `⌘⇧D` | Compact or comfortable rows | Everywhere |
| `G` then `T` `R` `L` `I` | Go to Today, RFPs, Library, Intake | Everywhere |
| `⌘Z` | Undo the last record, while its Undo is showing | Everywhere, outside text fields |
| `1`–`6` | Go to a stage | Inside an RFP, unless the page uses digits |
| `J` `K` | Next, previous item in the page's list | Every list page |
| `↵` | Open the selected item | Every list page, and a focused section |
| `/` | Find or filter | Every list page |
| `Esc` | Close the topmost overlay, leave editing, clear picks | Everywhere |
| `Esc` in Ask | Stop the answer while one runs, else leave full size | The Ask panel |
| `⌘↵` | Record the act: submit the form focus is in, or the page's one primary act | Every act |
| `1`–`9` | Pick the Nth choice in the open decision; in Write, open citation N | Decision forms, Write |
| `A` | Approve the open answer, as its button does | Draft › Document, Answers and To approve |
| `E` | Edit the selected thing | Write, a Library entry, extracted fields |
| `N` | New (RFP, intake) | Portfolio, Intake |
| `X`, `⇧X` | Pick a row, pick all | Library, Library used |
| `D D`, `C C` | Draft, run checks. Pressed twice because they cost money (D-059) | Write |

`⌘J` and `⌘⇧J` listen on `window` in the capture phase, beside the keymap, so an editor that keeps its own keys can't swallow them; they are still registered with `useKeys`, so `?` lists them.

Digits: a page that uses digits for its own choices or citations shadows the stage keys, and `?` shows which one is live. `E` means edit everywhere, so "open this section's evidence" is `↵` on the section.

### The `?` sheet is the registry

`?` lists every labelled binding registered now, grouped by where it applies, with shadowed keys left out. A key without a label works but isn't listed (arrow aliases). Nothing is hand-written in the sheet, so it can't drift from the code.

## 2. Feedback

- **A button that is working keeps its label and focus.** `<Button pending>` shows the Spinner before the label, sets `aria-busy`, ignores clicks, and stays focusable. It never turns into "Saving…", and never drops focus by becoming disabled.
- **A submit is never disabled for missing input.** It stays live. At rest it stands alone. Pressed early (a click or `⌘↵`), the form isn't sent: one line beside the button (under it where the bar wraps) says what's missing as a `FormError`, the field is marked `aria-invalid` and takes focus, and the line clears once the input is complete (DESIGN.md rule 9, D-198). No resting "needs a reason" line: beside an untouched form it reads as an error.
- **Waiting for the server shows where the wait is.** Moving between answers with `J`/`K` marks the row as loading at once and dims the answer pane until the next one lands.
- **Required is the default; only optional fields say so.** A label reads "Note (optional)" in the muted tone (`<Optional />`); nothing is marked "(required)", because an early press lands on the missing field and says what it needs.
- **Leaving with unsaved words asks in the app's own dialog** (Keep editing, Discard), never the browser's. Only a reload or closing the tab falls back to the browser.
- **Hints get out of the way.** Tooltips close on any key other than Tab, since a shortcut means the person moved on. Key hints on buttons hide on touch screens and below tablet width (`KbdHint`). The palette says "Nothing matches" only once the search for what's typed has answered.
- **The result is one line.** A toast in the past tense names the act and its object: "Approved 3.02". Errors say what to do, beside the control that failed.

## 3. Focus

Focus is never left on `<body>`.

1. **After a record that moves on** (Today, Approve and next): focus goes to the next item's heading, which settles in (`ActSettle`).
2. **After a record that stays** (a form on a stage page): focus stays on the button; the toast says what happened.
3. **After an item leaves a list** (approved, dismissed, merged): focus goes to the next item, or the previous one if it was last, or the list's empty state.
4. **After an overlay or a row's dock closes:** focus returns to what opened it. Opening a row's dock (Requirements, Fields) moves focus to the dock's heading, so Tab reaches its form next; J and K still move rows. An overlay opened by a key returns focus to where it was when the key was pressed.
5. **After Undo:** focus returns to the first field of the act, with what was entered put back.
6. **After an error:** focus goes to the field the error names.

`focusWhenReady()` and `focusNeighbour()` in `src/components/shell/focus.ts` do 1, 3 and 5; overlays do 4 by themselves, and `Dock` does it for rows.

## 4. Undo

One Undo, in the toast, for six seconds, and on `⌘Z`.

- **Held.** A record that moves the person on (Today's acts, Approve and next in Write) waits six seconds on this device before it is written. The screen moves at once, as if it were written: the row leaves the queue, the next act opens. Undo cancels it, so nothing reaches the record and nothing needs reversing. The act is written at once if the person records another act, hides the tab, or leaves the page.
- **Reversed.** A change written at once because it reports a result (a bulk Library change with counts) offers Undo that writes a reversing record, where the domain has one (D-049).
- **None.** Acts that make something the person needs to see now (a review link, a draft) are written at once and have no Undo. So are acts on a stage page that stay in place: the result is on the screen, and acting again changes it.

After Undo the person lands back on the act with what they entered restored (`useRestore`). If a held write fails, the error toast has "Open", which does the same.

The always-human list is unchanged: a held act is still a form a person submitted, recorded under their name with their rationale, six seconds later.
