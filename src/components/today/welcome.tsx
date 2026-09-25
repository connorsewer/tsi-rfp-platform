"use client";

import { ArrowRight, Compass, X } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { forgetTourAction, welcomedAction } from "@/app/onboarding-actions";
import { TOUR_SEEN_KEY } from "@/components/shell/tour-card";

export interface WelcomeChapter {
  key: string;
  title: string;
  minutes: number;
  href: string;
}

const noSubscribe = () => () => {};

function readLegacy(): boolean {
  try {
    return localStorage.getItem(TOUR_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * D-131. A person's first visit to Today: who they are here, what their role does, and the tour
 * chapters for that role. It stays on top of the queue until they start a chapter or close it.
 */
export function Welcome({ name, line, chapters, extra }: { name: string; line: string; chapters: WelcomeChapter[]; extra?: { label: string; href: string } }) {
  const [closed, setClosed] = useState(false);
  // A chapter just started from here: the tour card has the screen.
  const touring = useSearchParams().has("tour");
  const close = () => {
    setClosed(true);
    void welcomedAction();
  };
  // Someone who finished or hid the tour before the account kept it (the old browser flag) is welcomed already.
  const legacy = useSyncExternalStore(noSubscribe, readLegacy, () => false);
  useEffect(() => {
    if (!legacy) return;
    void welcomedAction();
    try {
      localStorage.removeItem(TOUR_SEEN_KEY);
    } catch {
      // Storage refused: it is read again next visit, which is harmless.
    }
  }, [legacy]);
  if (closed || touring || legacy) return null;
  return (
    <section aria-labelledby="welcome-title" className="border-b border-border px-4 py-4">
      <div className="flex items-start gap-2">
        <h2 id="welcome-title" className="min-w-0 flex-1 text-body font-semibold">
          Welcome, {name}
        </h2>
        <button type="button" onClick={close} aria-label="Close the welcome" className="-mt-1 -mr-1.5 inline-grid size-7 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring">
          <X aria-hidden className="size-3.5" />
        </button>
      </div>
      <p className="mt-1 text-table text-pretty text-muted-foreground">{line}</p>
      <ul className="mt-3 flex flex-col">
        {chapters.map((c, i) => (
          <li key={c.key}>
            <Link
              href={c.href}
              className="group -mx-2 flex items-center gap-2.5 rounded-sm px-2 py-1.5 text-table outline-none hover:bg-surface-hover focus-visible:focus-ring"
            >
              <Compass aria-hidden className={i === 0 ? "size-3.5 shrink-0 text-activity" : "size-3.5 shrink-0 text-muted-foreground"} />
              <span className="min-w-0 flex-1">{i === 0 ? `Start the tour: ${c.title}` : c.title}</span>
              <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{c.minutes} min</span>
            </Link>
          </li>
        ))}
        {extra && (
          <li>
            <Link href={extra.href} onClick={close} className="-mx-2 flex items-center gap-2.5 rounded-sm px-2 py-1.5 text-table outline-none hover:bg-surface-hover focus-visible:focus-ring">
              <ArrowRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">{extra.label}</span>
            </Link>
          </li>
        )}
      </ul>
    </section>
  );
}

/** After the welcome: one quiet line to pick the tour back up where the person left it. */
export function TourResume({ href, where }: { href: string; where: string }) {
  const [closed, setClosed] = useState(false);
  if (closed) return null;
  return (
    <div className="flex items-center gap-2 border-b border-border px-4 py-2 text-table">
      <Compass aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 text-muted-foreground">
        <Link href={href} className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
          Pick up the tour
        </Link>{" "}
        · {where}
      </span>
      <button
        type="button"
        onClick={() => {
          setClosed(true);
          void forgetTourAction();
        }}
        aria-label="Not now"
        className="-mr-1.5 inline-grid size-7 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring"
      >
        <X aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}
