/** Queue skeleton: six rows of two lines; the detail pane stays empty until an act is selected (today.md States). */
export default function TodayLoading() {
  return (
    <div data-bleed className="flex h-full min-h-0" aria-busy="true" aria-label="Loading your acts">
      <div className="flex w-[420px] shrink-0 flex-col border-r border-border bg-surface">
        <div className="border-b border-border px-4 pt-4 pb-3">
          <div className="text-lg leading-6 font-semibold">Today</div>
          <div className="mt-2 mb-3 h-3 w-56 rounded-xs bg-gray-100" />
          <div className="h-7 w-60 rounded-sm bg-gray-100" />
        </div>
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="grid grid-cols-[18px_1fr] gap-2.5 border-b border-border px-4 py-3">
            <div className="size-4 rounded-xs bg-gray-100" />
            <div className="grid gap-1.5">
              <div className="h-3 w-3/5 rounded-xs bg-gray-100" />
              <div className="h-2.5 w-4/5 rounded-xs bg-gray-100" />
            </div>
          </div>
        ))}
      </div>
      <div className="flex-1" />
    </div>
  );
}
