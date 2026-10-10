# Accessibility: what is checked today

This page says what we check and how to run each check. It is not a conformance claim. We have not audited the app against WCAG, and nothing here says we meet it.

## 1. Alert or status

A screen reader reads `role="alert"` at once and interrupts the person. `role="status"` waits until they pause.

- **Alert** is for an error, a failure or a refusal the person must act on now: a save that didn't go through, a missing reason after Record was pressed, a page that failed to load.
- **Status** is for everything else: a confirmation, a progress line ("Reading the package, 40%"), a count, an empty state, or a warning given before the person acts (for example, "Work is running on this RFP. Delete it once that finishes." when the delete dialog opens).
- A region that can hold either picks its role from what it shows, e.g. `role={error ? "alert" : "status"}`.
- Nothing uses `aria-live="assertive"`. Toasts (Sonner) are polite.

Every alert region was read in G-34 on 2026-10-09 (92 regions in 69 files then; the guard below does not recount them). All but one were errors and stay alerts; the delete dialog's advance warning became status.

**Guard:** `src/lib/design/alert-roles.test.ts` fails when

- `aria-live="assertive"` appears anywhere in `src`,
- a literal alert is not drawn in the error colour (`text-gov-contradicts` or `text-destructive`), outside the two page-level error screens and Ask's composer line.

Run it: `npx vitest run src/lib/design/alert-roles.test.ts`

## 2. Dialogs, alert dialogs and sheets

`src/components/ui/dialog.tsx`, `alert-dialog.tsx` and `sheet.tsx` wrap Base UI's dialog. We rely on its defaults and override none of them, except the RFP drawer (`rfp-drawer.tsx`), which sets both ends explicitly.

- **Focus is trapped** while it is open (modal by default), and the page behind is inert. Esc closes it.
- **Initial focus** goes to the first control inside: the first field in a form dialog, the Type "delete" box in the delete dialog. The corner close button comes last in the markup, so it is never first. Opened by touch, the popup itself takes focus so the keyboard doesn't pop up.
- **On close, focus returns** to the trigger, or to whatever had focus before when it was opened from a menu or a key. The RFP drawer sends focus to its title on open and back to its trigger on close.

How it was checked: read against Base UI's `initialFocus` and `finalFocus` defaults (`@base-ui/react` 1.8). There is no browser test of it yet.

## 3. Keyboard

`docs/ui/interaction.md` holds the key model (D-100): one listener, what each key means, and where focus goes after each kind of act. Press `?` anywhere in the app for the keys live on that page.

## 4. Colour contrast

`python3 docs/ui/check-contrast.py src/app/globals.css` checks the WCAG contrast of the token pairs, light and dark. Any `LOW` line is a failure. CI runs it on every full check (G-31). A new token is not checked until its pair is added to the script's list.

## 5. Page scan (G-31)

`npm run build && npm run e2e` starts the built app on a throwaway copy of the UI fixture (`scripts/fixture-server.sh`: no model key, no background timers), signs in through the form as the first super admin, and walks Today, one RFP's stages, the Library (home, a search, an entry), People, Settings, Ask opened and closed, and a signed-out review link. Each page is read by axe (WCAG 2.0 A and AA, 2.1 AA, 2.2 AA) once its heading shows. CI runs it after the build on every full check.

`tests/e2e/axe-baseline.json` holds today's violations by route pattern and rule, with how many elements break each. A pair it lacks, or a higher count, fails; which elements, and why, are in the HTML report (`playwright-report/`, uploaded by CI for three days when the run fails). The baseline only shrinks, by hand, in the PR that fixes a row. `E2E_AXE_WRITE=1 npm run e2e` rewrites it, for an `@axe-core/playwright` bump only, in that bump's PR. The run fails too if any press reached a model (`tests/e2e/teardown.ts`). In a cloud session, `PW_CHROMIUM=/opt/pw-browsers/chromium npm run e2e` uses the Chromium already on disk. `@axe-core/playwright` is held to the `playwright-core` that `@playwright/test` pins (`overrides` in package.json): bump the two together, or the typecheck fails.

## 6. Not checked yet

- No screen-reader walk-through on a real device.
- No audit against a WCAG level. Until those land, we make no conformance claim.
