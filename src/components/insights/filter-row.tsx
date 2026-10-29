"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { ListToolbar } from "@/components/tsi/list-toolbar";
import { TextLink } from "@/components/tsi/text-link";

export interface FilterChoices {
  /** Value to words, for each facet; a facet's no-filter choice is its `any` words. */
  period: Record<string, string>;
  company: Record<string, string>;
  /** Team only. */
  writer?: Record<string, string>;
}

/**
 * Insights › the filter row (D-327): Period, Company and, on Team, Writer, each a facet menu as every list's filters
 * are (D-287), in the URL so a link or Back keeps it. Under it, what the filter does not count, in sentences, and a
 * live line for a screen reader that names what is showing.
 */
export function InsightsFilterRow({
  view,
  value,
  choices,
  quarterTip,
  showing,
  notes,
  filtered,
}: {
  view: string;
  value: { period: string | null; company: string | null; writer: string | null };
  choices: FilterChoices;
  quarterTip: string;
  /** "Showing: Last 12 months · UAS". */
  showing: string;
  /** Plain sentences under the row: what Period leaves alone, and what the filter leaves out. */
  notes: string[];
  filtered: boolean;
}) {
  const router = useRouter();
  const path = usePathname();
  const search = useSearchParams();
  const set = (key: "period" | "company" | "writer", v: string | null) => {
    const q = new URLSearchParams(search.toString());
    q.set("view", view);
    if (v) q.set(key, v);
    else q.delete(key);
    router.push(`${path}?${q.toString()}`, { scroll: false });
  };
  const words = (m: Record<string, string>) => (v: string) => m[v] ?? v;
  return (
    <section aria-label="Filters" className="flex flex-col gap-1.5">
      <ListToolbar
        filters={
          <>
            <FacetMenu name="Period" value={value.period} options={Object.keys(choices.period)} labelFor={words(choices.period)} anyLabel="All time" tip={quarterTip} onChange={(v) => set("period", v)} />
            <FacetMenu name="Company" value={value.company} options={Object.keys(choices.company)} labelFor={words(choices.company)} anyLabel="All companies" onChange={(v) => set("company", v)} />
            {choices.writer && <FacetMenu name="Writer" value={value.writer} options={Object.keys(choices.writer)} labelFor={words(choices.writer)} anyLabel="All writers" onChange={(v) => set("writer", v)} />}
          </>
        }
      />
      {/* Its own line under the row, so a phone's sideways-scrolling row never cuts it off (Design). */}
      {filtered && (
        <TextLink href={`${path}?view=${view}`} scroll={false} className="self-start text-control">
          Clear filters
        </TextLink>
      )}
      {notes.map((n) => (
        <p key={n} className="text-meta text-muted-foreground">
          {n}
        </p>
      ))}
      <p aria-live="polite" className="sr-only">
        {showing}
      </p>
    </section>
  );
}
