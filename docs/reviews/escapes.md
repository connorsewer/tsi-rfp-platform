# Escapes

A bug that reached the live site or Nikki after review, one row each, newest first. The weekly retro adds rows; a change to `REVIEW.md` or the reviewers' briefs is checked against the PRs listed here once there are about ten.

A row is an escape when a reviewer could have seen it in the diff. A failure outside the code (Railway's own outage or the 21 Oct security incident, a buyer portal change) is not one.

| Found | Where | What went wrong | Caused by | Should have caught it |
|---|---|---|---|---|
| 2026-11-05 (retro 11-09) | Library, Word upload on live | Every .docx upload on live was refused: the import shells out to `unzip`, which the dev machine has and the run image did not, so local tests passed | #899, fixed by #905 (2 h) | Code review: a new call to a system program is checked against the run image (`Dockerfile`/nixpacks), not the dev machine |
| 2026-11-04 (retro 11-09) | Requirements, read again on a scanned RFP | "FOREIGN KEY constraint failed" for Connor: two reads of the same file ran at once | #867 (D-351), fixed by #893 (D-374, a read-again lock), 35 h after merge | Code review: a long read that writes rows is checked for a second read of the same file starting meanwhile |
| 2026-10-28 (retro 11-02) | Requirements, wide screens | An unnamed container query (`@max-2xl:flex`, `requirements-view.tsx:793` at 73695166d) measured the narrow words column, so the gate line showed while the Gate column was also visible | #788, fixed by #828 | Code review: name the container a query measures; the same kind of mistake was a "should" on #770 two days before |
| 2026-10-28 (retro 11-02) | Requirements, any width | The usual value went into a hover-only tooltip on a header cell that cannot take focus, so keyboard users could not read it (`table.tsx:291` at 84534e7f6) | #799, fixed by #825 | Code review: "nothing shown only on hover" (no review record on #799) |
| 2026-10-26 (retro 11-02) | Requirements table, live UCLA RFP | The usual value as a second word in a fixed-width header (124, 104, 112 px) wrapped mid-word: "Informational" broke (`table.tsx:295`, `:303` at 023bb0a8a) | #791, fixed by #799 | Code and Design: a fixed width checked with the longest real value; the shots showed only short values |
| 2026-10-25 (retro 11-02) | Requirements row panel on a phone | `sticky bottom-0` (`dock.tsx:68` at 499caafac) stays inside its parent, so under the RFP header it stopped at the top of the list, partly off screen | #770, fixed by #779 | Code review checked only whether a parent clipped it, not the parent's height |
