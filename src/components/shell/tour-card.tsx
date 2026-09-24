"use client";

import { ArrowLeft, ArrowRight, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { parseTour, TOUR_PARAM, TOUR_STEPS, tourHref } from "@/lib/tour/steps";

/** Set when someone finishes the tour or hides its invitation on Today; starting it doesn't count. */
export const TOUR_SEEN_KEY = "tsi:tour-done";

function markSeen() {
  try {
    localStorage.setItem(TOUR_SEEN_KEY, "1");
  } catch {
    // Private windows can refuse storage; the tour still works.
  }
}

/**
 * Flow review Phase 3 (FX-05). The first-run card: one step per page, bottom right, with Back
 * and Next. It shows only while the URL carries the tour, so following any other link ends it.
 */
export function TourCard() {
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const tour = parseTour(params.get(TOUR_PARAM));

  if (!tour) return null;
  const { step, rfpId } = tour;
  const s = TOUR_STEPS[step];
  const last = step === TOUR_STEPS.length - 1;
  const end = () => {
    const q = new URLSearchParams(params.toString());
    q.delete(TOUR_PARAM);
    router.replace(`${pathname}${q.size ? `?${q}` : ""}`, { scroll: false });
  };

  return (
    <aside
      aria-label="Tour"
      className="fixed right-4 bottom-4 z-40 flex w-[340px] max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-lg border border-border bg-popover p-4 text-popover-foreground shadow-overlay"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-meta text-muted-foreground tabular-nums">
          Tour · {step + 1} of {TOUR_STEPS.length}
        </span>
        <button type="button" onClick={end} aria-label="End the tour" className="-m-1 rounded-xs p-1 text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring">
          <X aria-hidden className="size-3.5" />
        </button>
      </div>
      <h2 className="text-body font-semibold">{s.title}</h2>
      <p className="text-table text-pretty text-muted-foreground">{s.body}</p>
      <div aria-hidden className="flex gap-1 pt-1">
        {TOUR_STEPS.map((t, i) => (
          <span key={t.title} className={i <= step ? "h-0.5 flex-1 rounded-full bg-foreground" : "h-0.5 flex-1 rounded-full bg-border"} />
        ))}
      </div>
      <div className="flex items-center justify-between pt-1">
        {step > 0 ? (
          <Link href={tourHref(step - 1, rfpId)} className="inline-flex items-center gap-1 rounded-xs text-table text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring">
            <ArrowLeft aria-hidden className="size-3.5" />
            Back
          </Link>
        ) : (
          <span />
        )}
        {last ? (
          <Link href="/today" onClick={markSeen} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-table font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:focus-ring">
            Finish
          </Link>
        ) : (
          <Link href={tourHref(step + 1, rfpId)} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-table font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:focus-ring">
            Next: {TOUR_STEPS[step + 1].title}
            <ArrowRight aria-hidden className="size-3.5" />
          </Link>
        )}
      </div>
    </aside>
  );
}
