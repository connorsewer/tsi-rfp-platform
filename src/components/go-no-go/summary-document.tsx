import type { Cite } from "@/lib/decide/go-no-go";
import { citeText, type Part, type Row, type SummaryWords } from "@/lib/go-no-go/words";
import { cn } from "@/lib/utils";
import { Tip } from "@/components/tsi/tip";
import { TextLink } from "@/components/tsi/text-link";
import { TeamNoteList } from "@/components/decide/team-notes";

/**
 * The go/no-go summary as a document: one 68ch column, recommendation first, the words that leave
 * the app in the reading face and the app's labels in Geist. `cites` is "link" in the app (each
 * source opens the evidence panel) and "plain" on a shared link or on paper, where a source reads
 * "Solicitation.pdf, page 14" and opens nothing. Server-safe: no hooks, no state.
 */
export function SummaryDocument({ words, cites, className }: { words: SummaryWords; cites: "link" | "plain"; className?: string }) {
  return (
    <article className={cn("go-no-go-print flex max-w-[68ch] flex-col gap-8", className)} aria-labelledby="gng-title">
      <header className="flex flex-col gap-1.5">
        <p className="text-meta text-muted-foreground">{words.eyebrow}</p>
        <h1 id="gng-title" className="text-title font-semibold text-balance">
          {words.title}
        </h1>
        {words.about && <p className="text-table text-muted-foreground">{words.about}</p>}
      </header>

      <section aria-label="Recommendation" className="flex flex-col gap-2 border-l-2 border-activity pl-4">
        <p className="font-reading text-title-sm font-semibold text-pretty">{words.headline}</p>
        {words.sub && <p className="text-table text-pretty text-muted-foreground">{words.sub}</p>}
        {words.conditions.length > 0 && (
          <ul className="flex list-disc flex-col gap-1 pl-4 font-reading text-reading marker:text-tertiary">
            {words.conditions.map((c, i) => (
              <li key={i} className="text-pretty">
                {c}
              </li>
            ))}
          </ul>
        )}
        {words.rationale && <blockquote className="font-reading text-reading text-pretty text-secondary-text">&ldquo;{words.rationale}&rdquo;</blockquote>}
      </section>

      {words.team.length > 0 && (
        <section aria-labelledby="gng-team" className="flex flex-col gap-3">
          <h2 id="gng-team" className="text-title-sm font-semibold">
            From the team
          </h2>
          <TeamNoteList notes={words.team} />
        </section>
      )}

      {words.glance.length > 0 && (
        <section aria-labelledby="gng-glance" className="flex flex-col gap-3">
          <h2 id="gng-glance" className="text-title-sm font-semibold">
            At a glance
          </h2>
          <Rows rows={words.glance} cites={cites} />
        </section>
      )}

      {words.parts.map((p) => (
        <PartView key={p.id} part={p} cites={cites} />
      ))}

      <footer className="flex flex-col gap-1 border-t border-border pt-4 text-meta text-muted-foreground">
        {words.stale && <p className="text-pretty text-foreground">{words.stale}</p>}
        {words.footer.map((f, i) => (
          <p key={i} className="text-pretty">
            {f}
          </p>
        ))}
      </footer>
    </article>
  );
}

function PartView({ part, cites }: { part: Part; cites: "link" | "plain" }) {
  const nothing = !part.rows.length && !part.lines.length && !part.items.length;
  if (nothing && !part.empty) return null;
  return (
    <section aria-labelledby={`gng-${part.id}`} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id={`gng-${part.id}`} className="text-title-sm font-semibold">
          {part.title}
        </h2>
        {part.lead && <p className="text-table text-muted-foreground">{part.lead}</p>}
      </div>
      {nothing && <p className="text-table text-pretty text-muted-foreground">{part.empty}</p>}
      {part.rows.length > 0 && <Rows rows={part.rows} cites={cites} />}
      {part.lines.length > 0 && (
        <ul className="flex flex-col gap-2">
          {part.lines.map((l, i) => (
            <li key={i} className="font-reading text-reading text-pretty">
              <span className="font-sans text-table text-muted-foreground">{l.kind}: </span>
              {l.text}
              <Sources cites={l.cites} mode={cites} />
            </li>
          ))}
        </ul>
      )}
      {part.items.length > 0 && (
        <ul className="flex list-disc flex-col gap-1 pl-4 font-reading text-reading marker:text-tertiary">
          {part.items.map((t, i) => (
            <li key={i} className="text-pretty">
              {t}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Rows({ rows, cites }: { rows: Row[]; cites: "link" | "plain" }) {
  return (
    <dl className="grid grid-cols-[minmax(9rem,auto)_minmax(0,1fr)] gap-x-6 gap-y-2">
      {rows.map((r, i) => (
        <div key={i} className="contents">
          <dt className="pt-0.5 text-table text-muted-foreground">{r.label}</dt>
          <dd className="font-reading text-reading text-pretty">
            {r.value}
            {r.note && <span className="ml-2 font-sans text-meta text-muted-foreground">{r.note}</span>}
            <Sources cites={r.cites} mode={cites} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Sources({ cites, mode }: { cites: Cite[]; mode: "link" | "plain" }) {
  if (!cites.length) return null;
  if (mode === "plain")
    return <span className="ml-2 font-sans text-meta text-muted-foreground">({cites.map(citeText).join("; ")})</span>;
  return (
    <>
      {cites.map((c) => (
        <Tip key={`${c.ev} ${c.label}`} text={citeText(c)}><TextLink
          inline
          href={`?ev=${encodeURIComponent(c.ev)}`}
          scroll={false}
          className="ml-1.5 font-sans text-meta"
        >
          {c.label}
        </TextLink></Tip>
      ))}
    </>
  );
}

/**
 * On paper only the summary prints: the app around it (rail, bars, dock) is hidden, so "Save as
 * PDF" from the browser gives the document alone. Scoped to pages that draw a summary.
 */
export function SummaryPrintStyle() {
  return (
    <style>{`@media print {
  body :not(:has(.go-no-go-print)):not(.go-no-go-print):not(.go-no-go-print *) { display: none !important; }
  :has(> .go-no-go-print), :has(.go-no-go-print) { position: static !important; inset: auto !important; margin: 0 !important; padding: 0 !important; border: 0 !important; height: auto !important; min-height: 0 !important; overflow: visible !important; display: block !important; }
  .go-no-go-print { max-width: 100%; padding: 0; color: #111; }
  .go-no-go-print a { color: inherit; text-decoration: none; }
}`}</style>
  );
}
