import type { TeamNoteWords } from "@/lib/go-no-go/words";

/**
 * D-194 "From the team" (design audit C1 and the fold): the team's notes in the person's own words,
 * each with who wrote it, where and when. One shape on Decision, the go/no-go summary, its link and
 * on paper. Solid, never suggested: these are people's words. Server-safe: no hooks, no state.
 */
export function TeamNoteList({ notes }: { notes: readonly TeamNoteWords[] }) {
  if (!notes.length) return null;
  return (
    <ul className="flex flex-col gap-3">
      {notes.map((n, i) => (
        <li key={i} className="flex flex-col gap-0.5 border-l-2 border-border-strong pl-3">
          <p className="font-reading text-reading text-pretty whitespace-pre-line">{n.text}</p>
          <p className="text-meta text-muted-foreground">{n.who}</p>
        </li>
      ))}
    </ul>
  );
}
