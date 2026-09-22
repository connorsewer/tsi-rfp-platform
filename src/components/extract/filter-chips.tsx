import Link from "next/link";
import { label } from "@/components/rfp/labels";

/**
 * Filters as links, so a filtered view is a URL and needs no client state.
 * ponytail: query params over a client filter store — one is shareable, the other isn't.
 */
export function FilterChips({
  name,
  legend,
  options,
  active,
  basePath,
  params,
}: {
  name: string;
  legend: string;
  options: readonly string[];
  active: string | null;
  basePath: string;
  params: Record<string, string | undefined>;
}) {
  const href = (value: string | null) => {
    const next = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...params, [name]: value ?? undefined })) {
      if (v) next.set(k, v);
    }
    const query = next.toString();
    return query ? `${basePath}?${query}` : basePath;
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-semibold uppercase text-muted-foreground">{legend}</span>
      <Link
        href={href(null)}
        aria-current={active === null ? "true" : undefined}
        className={chipClass(active === null)}
      >
        All
      </Link>
      {options.map((option) => (
        <Link
          key={option}
          href={href(option)}
          aria-current={active === option ? "true" : undefined}
          className={chipClass(active === option)}
        >
          {label(option)}
        </Link>
      ))}
    </div>
  );
}

function chipClass(selected: boolean): string {
  return `inline-flex items-center rounded-sm border px-2 py-0.5 text-xs font-semibold outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring ${
    selected ? "border-accent-strong bg-card font-bold text-accent-strong" : "border-border bg-card text-muted-foreground hover:text-foreground"
  }`;
}
