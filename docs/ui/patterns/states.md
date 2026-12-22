# Empty states, refusals and explanations

Pattern file under [DESIGN.md](../../DESIGN.md) v3 (D-295). DESIGN.md rule 10. The text below moved from DESIGN.md v2 word for word, with the v2 rule numbers kept in brackets (a "rule N" inside the moved text is v2's numbering; DESIGN.md section 7 maps it); where an approved ruling changes it, a **Changing** line says what changes and which PR lands it. Until that PR merges, the app follows the text as written. Where this file and DESIGN.md disagree, DESIGN.md wins and this file is fixed.

## Empty states

- (v2 rule 14) **Empty states and empty frames.** One sentence of what is missing and one act, left-aligned at the content's start in body text, never centred. A list and its detail never show two empty states at once. A card with nothing to show keeps its header band and puts its sentence and act inside, led by the section's icon tile, so a new RFP shows where things will appear. A chart with nothing to show is not drawn: the run chart draws once a plan exists, and before that its card holds the sentence. One component draws every empty state (`EmptyState`, `src/components/tsi/empty-state.tsx`): icon tile, one sentence, one act, bare on a page or inside a card body; a card never collapses to its band with "None yet" in the count slot. A view that waits on an earlier step (Review's To approve and Final QA before anything is drafted) shows one gated line with the way back as its act ("Nothing to approve until answers are drafted. Go to Draft").

One sentence of what's missing and one act, nothing else, left-aligned in body text (rule 14). Not-yet, no-match, refused and bad-link states share the shape. A state that ends in a sentence with nothing to press is a defect; a link that promises rows and lands on none is a worse one.

## Still to fill

A form field a person has not filled yet is not an error (D-394, W-36). It looks like any other field: the plain surface and its solid border, with any example as a placeholder one step lighter than typed words (`text-tertiary`), so an example never reads as filled. It takes no grey fill, which is the look of a field that cannot be changed. The side card's "Still to fill" list (or count) says which fields are blank. Red is kept for a save or a submit that fails, said in words with the icon (`FormError`, [colour.md](colour.md)); a field is never red only because it is empty. First on Draft › Proposal (`data-missing` in `components/write/proposal-form.tsx` marks it for the list, with no look of its own).

## Refusals and failed notes

One shape, everywhere, Ask included: an app sentence that says what did not happen, why in the app's words (`words.md`), and who can or what to do next ("This RFP is closed, so nothing on it changes. A super admin can reopen it."). Never provider or model text, never a first-person "I can't", never an id or a number the person didn't ask for. A refused press never replaces the page: the sentence lands where the act was, and the place in a queue is kept.

## Explanations

- (v2 rule 17, also in page-frame.md) **Explanations.** A sentence that explains how the app works appears once, where the act is, one line at most. Longer explanations live in the tour card or in a `Tip` behind an info icon beside the heading they explain. Anything shown to teach a new person (the welcome, Ask's empty-state note) stays until they hide it. No page shows a guidance strip (D-360).

## How the page answers back

The product is a careful colleague who has already read everything: quiet, exact, quick to act, never theatrical. Its character shows in how the page answers back, not in decoration.

- Every reversible act gets a toast with Undo and `⌘Z`; a bulk act gets a confirmation that names the count and an Undo after.
- After a page has loaded, only the row a person or Ask just changed moves: it lands once and stays. The row settle happens on first load only.
- A button says what it will do and, after, what it did ("Record outcome" → "Recorded").
- "Show me" shows: the thing it names is lit when the page arrives.
- One blue dot means one thing waits on you, and pressing it opens that thing.
- Nothing decorative on a work screen. The sign-in page is the one allowed moment, and it should be used, quietly. A milestone's seal (motion.md) is a celebration, not decoration.
