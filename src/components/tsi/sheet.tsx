import { cn } from "@/lib/utils";

/**
 * DESIGN.md Elevation: the Document is a sheet, not a card. As it prints, it is paper (the
 * template's face, a soft shadow, letter width, an inch of margin); while writing, a white page with room
 * for notes and only the top margin a working page needs.
 * One component draws both, so the sheet keeps one edge and radius wherever it is shown.
 */
export function Sheet({ print, ref, className, children }: { print: boolean; ref?: React.Ref<HTMLElement>; className?: string; children: React.ReactNode }) {
  return (
    <article
      ref={ref}
      className={cn("w-full min-w-0 rounded-md border border-border", print ? "paper mx-auto max-w-[51rem] px-6 py-10 shadow-raised @3xl:px-18" : "max-w-[72rem] bg-surface px-6 py-6 @2xl:px-12 @2xl:py-8", className)}
    >
      {children}
    </article>
  );
}
