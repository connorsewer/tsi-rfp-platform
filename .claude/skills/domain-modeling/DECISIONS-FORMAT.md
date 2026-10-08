# Decision format

Decisions live in `docs/DECISIONS.md`, newest last, one heading each. The coordinator gives out the number.

## Template

```md
## D-NNN · YYYY-MM-DD · What was decided, as a plain sentence
- **Why.** Who decided, when, and the problem it answers. Link the design, review or call it came from.
- **<Part>.** One bullet per part of the decision, in words a new reader can act on. Name the files, values and events it touches.
- **Not here.** What this decision deliberately leaves out, when a reader would assume otherwise.
- **Takes effect** when, if that's later than the merge (for example, with a step of a work order).
```

## Rules

- **Say what was chosen, not what was discussed.** Rejected options appear only when a reader would otherwise suggest them again.
- **Name what it replaces.** When a decision changes an earlier one, say which, and quote the words that no longer hold.
- **Keep the voice.** Plain sentences, people's names, and the app's own words from `docs/GLOSSARY.md`.
- **Never rewrite an old decision.** A new one replaces it, and the old one stays as written.
