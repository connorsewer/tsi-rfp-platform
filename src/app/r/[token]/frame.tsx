import type { ReactNode } from "react";

/** The review link's own shell: no workspace nav, since the link can open nothing else. */
export function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-measure flex-col gap-6 px-4 pt-6 pb-16 sm:px-6 sm:pt-10">
      <p className="flex items-center gap-2 text-body">
        <span className="font-semibold tracking-wide text-foreground">TSI</span>
        <span aria-hidden className="h-3.5 w-px bg-border-strong" />
        <span className="text-muted-foreground">Review request</span>
      </p>
      {children}
      <footer className="border-t border-border pt-4 text-meta text-tertiary">Your review goes only to the person who asked. Nothing here is sent anywhere else.</footer>
    </div>
  );
}

export function Notice({ title, children, level = 1 }: { title: string; children?: ReactNode; level?: 1 | 2 }) {
  const H = level === 1 ? "h1" : "h2";
  return (
    <section className="rounded-md border border-border bg-surface p-5">
      <H className="text-title-sm font-semibold">{title}</H>
      {children && <div className="mt-1.5 text-body text-muted-foreground">{children}</div>}
    </section>
  );
}

export const isPast = (iso: string | null) => !!iso && new Date(iso).getTime() < Date.now();

/** "Danielle (Dani) Smathers" goes by Dani. */
export const firstName = (name: string) => /\(([^)]+)\)/.exec(name)?.[1].trim().split(/\s+/)[0] ?? name.trim().split(/\s+/)[0];
