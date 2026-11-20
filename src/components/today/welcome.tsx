"use client";

import { ArrowRight, BookOpenText, Compass, FlaskConical, X } from "lucide-react";
import Link from "@/components/ui/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState, useSyncExternalStore, useTransition } from "react";
import { forgetTourAction, startPracticeAction, welcomeShownAction, welcomedAction } from "@/app/onboarding-actions";
import { Spinner } from "@/components/ui/spinner";
import { TOUR_SEEN_KEY } from "@/components/shell/tour-card";
import { withGuide } from "@/lib/tour/guide";
import { TextLink } from "@/components/tsi/text-link";
import { HIT_AREA } from "@/components/ui/hit-area";
import { cn } from "@/lib/utils";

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
 * chapters for that role. It stays on top of the queue until they start a chapter or close it, or
 * retires on its own once they've recorded an act or seen it on three days (rule 17, TourOffer).
 */
export function Welcome({
  name,
  line,
  chapters,
  practice,
  extra,
}: {
  name: string;
  line: string;
  chapters: WelcomeChapter[];
  /** D-132: writers and admins can practise; `href` when their practice RFP is already under way. */
  practice?: { href: string | null; minutes: number };
  extra?: { label: string; href: string };
}) {
  const [closed, setClosed] = useState(false);
  // A chapter just started from here: the tour card has the screen.
  const params = useSearchParams();
  const pathname = usePathname();
  const touring = params.has("tour");
  const close = () => {
    setClosed(true);
    void welcomedAction();
  };
  // Someone who finished or hid the tour before the account kept it (the old browser flag) is welcomed already.
  const legacy = useSyncExternalStore(noSubscribe, readLegacy, () => false);
  useEffect(() => {
    if (!touring) void welcomeShownAction();
  }, [touring]);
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
    <section aria-labelledby="welcome-title" className="border-b border-border px-(--gutter) py-4">
      <div className="flex items-start gap-2">
        <h2 id="welcome-title" className="min-w-0 flex-1 text-body font-semibold">
          Welcome, {name}
        </h2>
        <button type="button" onClick={close} aria-label="Close the welcome" className={cn(HIT_AREA, "-mt-1 -mr-1.5 inline-grid size-7 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring")}>
          <X aria-hidden className="size-3.5" />
        </button>
      </div>
      <p className="mt-1 text-table text-pretty text-muted-foreground">{line}</p>
      <ul className="mt-3 flex flex-col">
        {chapters.map((c, i) => (
          <li key={c.key}>
            <Link
              href={c.href}
              className="group -mx-2 flex items-center gap-2.5 rounded-sm px-2 py-1.5 pointer-coarse:min-h-11 text-table outline-none hover:bg-surface-hover focus-visible:focus-ring"
            >
              <Compass aria-hidden className={i === 0 ? "size-3.5 shrink-0 text-activity" : "size-3.5 shrink-0 text-muted-foreground"} />
              <span className="min-w-0 flex-1">{i === 0 ? `Start the tour: ${c.title}` : c.title}</span>
              <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{c.minutes} min</span>
            </Link>
          </li>
        ))}
        {practice && (
          <li>
            <PracticeRow href={practice.href} minutes={practice.minutes} />
          </li>
        )}
        <li>
          {/* D-173: the whole process on one screen, with every other tour. The welcome stays until it's closed. */}
          <Link href={withGuide(pathname, params.toString(), true)} scroll={false} className="-mx-2 flex items-center gap-2.5 rounded-sm px-2 py-1.5 pointer-coarse:min-h-11 text-table outline-none hover:bg-surface-hover focus-visible:focus-ring">
            <BookOpenText aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">How the app works</span>
            <span className="shrink-0 text-meta text-muted-foreground">Every stage and tour</span>
          </Link>
        </li>
        {extra && (
          <li>
            <Link href={extra.href} onClick={close} className="-mx-2 flex items-center gap-2.5 rounded-sm px-2 py-1.5 pointer-coarse:min-h-11 text-table outline-none hover:bg-surface-hover focus-visible:focus-ring">
              <ArrowRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">{extra.label}</span>
            </Link>
          </li>
        )}
      </ul>
    </section>
  );
}

function PracticeRow({ href, minutes, label = "Practice on a sample RFP" }: { href: string | null; minutes: number; label?: string }) {
  const [pending, start] = useTransition();
  const row = "-mx-2 flex w-[calc(100%+1rem)] items-center gap-2.5 rounded-sm px-2 py-1.5 pointer-coarse:min-h-11 text-left text-table outline-none hover:bg-surface-hover focus-visible:focus-ring";
  const inner = (
    <>
      <FlaskConical aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">{href ? "Pick up your practice RFP" : label}</span>
      <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{pending ? <Spinner className="size-3.5" /> : `${minutes} min`}</span>
    </>
  );
  if (href)
    return (
      <Link href={href} className={row}>
        {inner}
      </Link>
    );
  return (
    <button type="button" aria-busy={pending} onClick={() => start(() => startPracticeAction())} className={row}>
      {inner}
    </button>
  );
}

/** After the welcome: one quiet line to pick the tour back up where the person left it. */
export function TourResume({ href, where }: { href: string; where: string }) {
  const [closed, setClosed] = useState(false);
  if (closed) return null;
  return (
    <div className="flex items-center gap-2 border-b border-border px-(--gutter) py-2 text-table">
      <Compass aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 text-muted-foreground">
        <TextLink inline href={href} className="pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">
          Continue the tour
        </TextLink>{" "}
        · {where}
      </span>
      <button
        type="button"
        onClick={() => {
          setClosed(true);
          void forgetTourAction();
        }}
        className="-mr-1.5 h-7 shrink-0 rounded-sm px-2 text-meta font-medium text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring pointer-coarse:h-11"
      >
        Hide
      </button>
    </div>
  );
}

/** The welcome retired on its own (rule 17): the first tour as one line, until the person starts it or closes the line. */
export function TourOffer({ title, minutes, href }: { title: string; minutes: number; href: string }) {
  const [closed, setClosed] = useState(false);
  if (closed) return null;
  return (
    <div className="flex items-center gap-2 border-b border-border px-(--gutter) py-2 text-table">
      <Compass aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 text-muted-foreground">
        <TextLink inline href={href} className="pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">
          Begin the tour of Signet
        </TextLink>
        {/* On a phone the line keeps the link, the minutes and Hide on one row; the tour's name waits on its first page. */}
        <span className="max-sm:hidden"> · {title}</span>
      </span>
      <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{minutes} min</span>
      <button
        type="button"
        onClick={() => {
          setClosed(true);
          void welcomedAction();
        }}
        className="-mr-1.5 h-7 shrink-0 rounded-sm px-2 text-meta font-medium text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring pointer-coarse:h-11"
      >
        Hide
      </button>
    </div>
  );
}

/** ⌘K "Practice on a sample RFP" when there's none yet, or "Start the practice again". */
export function PracticeOffer({ again, minutes }: { again: boolean; minutes: number }) {
  return (
    <section aria-labelledby="practice-title" className="border-b border-border px-(--gutter) py-4">
      <h2 id="practice-title" className="text-body font-semibold">
        {again ? "Start the practice again" : "Practice on a sample RFP"}
      </h2>
      <p className="mt-1 text-table text-pretty text-muted-foreground">
        {again
          ? "Your practice RFP is set aside and a fresh one starts at Triage. Only you see either."
          : "A small made-up bid that only you can see. The tour asks you to do each act on it: decide, lead, approve and ask an expert. Nothing reaches real work."}
      </p>
      <ul className="mt-3">
        <li>
          <PracticeRow href={null} minutes={minutes} label={again ? "Start a fresh practice RFP" : "Start practicing"} />
        </li>
      </ul>
    </section>
  );
}
