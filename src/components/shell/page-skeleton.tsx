/** Audit T-13. A quiet placeholder while a page's data loads: a heading line and a few rows, no spinner. */
export function PageSkeleton({ rows = 6, label = "Loading" }: { rows?: number; label?: string }) {
  return (
    <div className="flex max-w-[1100px] flex-col gap-4" aria-busy="true" aria-label={label}>
      <div className="flex flex-col gap-2">
        <div className="h-5 w-48 rounded-xs bg-gray-100" />
        <div className="h-3 w-80 max-w-full rounded-xs bg-gray-100" />
      </div>
      <div className="flex flex-col rounded-md border border-border bg-surface">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="grid gap-1.5 border-b border-border px-4 py-3 last:border-b-0">
            <div className="h-3 rounded-xs bg-gray-100" style={{ width: `${55 + ((i * 17) % 35)}%` }} />
            <div className="h-2.5 w-2/5 rounded-xs bg-gray-100" />
          </div>
        ))}
      </div>
    </div>
  );
}
