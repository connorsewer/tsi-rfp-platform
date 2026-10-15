import type { ReactNode } from "react";
import { Card } from "@/components/tsi/card";

/**
 * The review link's own shell: no workspace nav, since the link can open nothing else. The privacy
 * promise is said once, under the ask, not again in a footer.
 */
export function Frame({ children, kind = "Review request" }: { children: ReactNode; kind?: string }) {
  return (
    <div className="mx-auto flex max-w-measure flex-col gap-6 px-4 pt-6 pb-16 sm:px-6 sm:pt-10">
      <p className="flex items-center gap-2 text-body">
        <span className="font-semibold tracking-wide text-foreground">TSI</span>
        <span aria-hidden className="h-3.5 w-px bg-border-strong" />
        <span className="text-muted-foreground">{kind}</span>
      </p>
      {children}
    </div>
  );
}

export function Notice({ title, children, level = 1 }: { title: string; children?: ReactNode; level?: 1 | 2 }) {
  const H = level === 1 ? "h1" : "h2";
  return (
    // The shared Card with no band: the notice is the heading of the page, so it carries its own h1.
    <Card bodyClassName="p-5">
      <H className="text-title-sm font-semibold">{title}</H>
      {children && <div className="mt-1.5 text-body text-muted-foreground">{children}</div>}
    </Card>
  );
}

export const isPast = (iso: string | null) => !!iso && new Date(iso).getTime() < Date.now();

/** "Danielle (Dani) Smathers" goes by Dani. */
export { firstName } from "@/lib/text/first-name";
