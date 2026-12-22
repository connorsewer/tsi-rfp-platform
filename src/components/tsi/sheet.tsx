import { PX_PER_PT, type PaperFormat } from "@/lib/export/styles/paper-look";
import { cn } from "@/lib/utils";
import { PaperProvider } from "./paper";

/**
 * DESIGN.md Elevation: the Document is a sheet, not a card. As it prints, it is paper (the
 * template's face, a soft shadow, letter width, an inch of margin); while writing, a white page with room
 * for notes and only the top margin a working page needs.
 * One component draws both, so the sheet keeps one edge and radius wherever it is shown.
 * D-653: the paper stays light in the dark theme, the editor on it included, and draws in the
 * document's format (D-575) when it has one.
 */
const NO_FORMAT: PaperFormat = { font: null, size_pt: null };

const paperStyle = (f: PaperFormat): React.CSSProperties | undefined =>
  f.font || f.size_pt ? ({ ...(f.font ? { "--paper-font": `"${f.font}", var(--font-sans)` } : {}), ...(f.size_pt ? { "--paper-min": `${f.size_pt * PX_PER_PT}px` } : {}) } as React.CSSProperties) : undefined;

export function Sheet({ print, format = NO_FORMAT, ref, className, children }: { print: boolean; format?: PaperFormat; ref?: React.Ref<HTMLElement>; className?: string; children: React.ReactNode }) {
  return (
    <article
      ref={ref}
      data-theme={print ? "light" : undefined}
      style={print ? paperStyle(format) : undefined}
      className={cn("w-full min-w-0 rounded-md border border-border", print ? "paper @container/paper mx-auto max-w-[51rem] px-6 py-10 shadow-raised @3xl:px-18" : "max-w-[72rem] bg-surface px-6 py-6 @2xl:px-12 @2xl:py-8", className)}
    >
      {/* Always the provider, so switching views keeps the page, and an answer being edited, mounted. */}
      <PaperProvider value={print ? format : null}>{children}</PaperProvider>
    </article>
  );
}
