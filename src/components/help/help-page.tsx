"use client";

import { ChevronRight, Search } from "lucide-react";
import Link from "@/components/ui/link";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { TextLink } from "@/components/tsi/text-link";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { helpWords } from "@/lib/tour/help";
import { isNew, seenDay, storeSeen, todayEastern } from "@/lib/shell/whats-new-seen";
import { cn } from "@/lib/utils";

/**
 * D-345. The Help page's two parts. How do I… is every help topic the reader's role can do, by page,
 * with a search box, each opening in place with its steps and Show me. What is new is the dated list of
 * changes, newest first: the last seven days open, older days folded under Earlier changes. Both come
 * from the same files Ask reads (lib/tour/help.ts, lib/tour/whats-new.ts).
 */

export interface HelpTopicView {
  id: string;
  /** "How do I …?" */
  question: string;
  words: string;
  answer: string;
  /** Each way as a line: "Requirements: More › In the response…". */
  steps: string[];
  /** The page Show me opens, or null when the topic is shown only by a tour card. */
  href: string | null;
  /** The tour card that shows it, for "Show me in the tour". */
  tour: string | null;
}

export interface WhatsNewView {
  date: string;
  /** "Thu, Oct 30" */
  day: string;
  place: string;
  text: string;
  href: string | null;
}

/** One press target on a touch screen (44 px), as every chip, link and row on this page takes. */
const TOUCH = "pointer-coarse:min-h-11";

export function HowDoI({ groups }: { groups: Array<{ name: string; topics: HelpTopicView[] }> }) {
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState(groups[0]?.name ?? "");
  const chips = useRef<HTMLElement>(null);
  const words = helpWords(query);
  const shown = useMemo(
    () =>
      groups
        .map((g) => ({
          ...g,
          topics: words.length ? g.topics.filter((t) => { const hay = helpWords(`${t.question} ${t.words}`); return words.every((w) => hay.some((h) => h.startsWith(w) || w.startsWith(h))); }) : g.topics,
        }))
        .filter((g) => g.topics.length),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [groups, query],
  );
  const count = shown.reduce((n, g) => n + g.topics.length, 0);

  // A topic named in the address opens and comes into view, as a link from What is new or Ask lands.
  useEffect(() => {
    const open = () => {
      let id = "";
      try {
        id = decodeURIComponent(window.location.hash.slice(1));
      } catch {
        return; // A hash that is not a topic name: the page shows as usual.
      }
      const el = id ? document.getElementById(id) : null;
      if (el instanceof HTMLDetailsElement) {
        el.open = true;
        el.scrollIntoView({ block: "start" });
      }
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, []);

  // The group being read is the current one, in the list and in the chips, as the reader scrolls.
  useEffect(() => {
    const sections = [...document.querySelectorAll<HTMLElement>("section[data-help-group]")];
    if (!sections.length || typeof IntersectionObserver === "undefined") return;
    const seen = new Map<string, boolean>();
    const watch = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.getAttribute("data-help-group") ?? "", e.isIntersecting);
        const first = sections.find((s) => seen.get(s.getAttribute("data-help-group") ?? ""));
        if (first) setCurrent(first.getAttribute("data-help-group") ?? "");
      },
      // A thin band a quarter of the way down: the group that crosses it is the one being read.
      { rootMargin: "-25% 0px -74% 0px" },
    );
    sections.forEach((s) => watch.observe(s));
    return () => watch.disconnect();
  }, [shown]);

  // On a phone the current chip stays in view in its row. Only the row scrolls, so the page's own scroll is not stopped.
  useEffect(() => {
    const row = chips.current;
    const chip = row?.querySelector<HTMLElement>(`[data-group="${CSS.escape(current)}"]`);
    if (!row || !chip || row.scrollWidth <= row.clientWidth) return;
    row.scrollTo({ left: chip.offsetLeft - (row.clientWidth - chip.offsetWidth) / 2, behavior: "smooth" });
  }, [current]);

  const go = (name: string) => {
    setCurrent(name);
    document.getElementById(groupId(name))?.scrollIntoView({ block: "start", behavior: "smooth" });
  };

  return (
    <div className="flex flex-col gap-4">
      <label className="relative block max-w-xl">
        <span className="sr-only">Search the topics</span>
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search, for example “late expert”" className={cn("pl-8", TOUCH)} />
      </label>
      {/* Always in the page, so the first count after typing is read out too. */}
      <p role="status" className={cn("text-meta text-muted-foreground", !query && "sr-only")}>
        {query ? (count ? `${count.toLocaleString()} ${count === 1 ? "topic matches" : "topics match"} “${query}”.` : `No topic matches “${query}”. Try fewer words, or ask Ask.`) : ""}
      </p>
      {/* Phone: the groups are a row of chips that scrolls sideways; the last one shows cut at the edge. */}
      <nav ref={chips} className="relative -mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 @3xl:hidden" aria-label="Groups">
        {shown.map((g) => (
          <button
            key={g.name}
            type="button"
            data-group={g.name}
            aria-current={current === g.name ? "true" : undefined}
            onClick={() => go(g.name)}
            className={cn(
              "shrink-0 rounded-full border border-border px-3 py-1 text-control whitespace-nowrap text-muted-foreground focus-visible:focus-ring",
              TOUCH,
              current === g.name && "border-transparent bg-surface-selected text-foreground",
            )}
          >
            {g.name}
          </button>
        ))}
      </nav>
      <div className="grid gap-8 @3xl:grid-cols-[12rem_minmax(0,1fr)]">
        <nav aria-label="Groups" className="hidden @3xl:block">
          <ul className="sticky top-4 flex flex-col gap-0.5">
            {shown.map((g) => (
              <li key={g.name}>
                <a
                  href={`#${groupId(g.name)}`}
                  onClick={() => setCurrent(g.name)}
                  aria-current={current === g.name ? "true" : undefined}
                  className={cn("flex items-center justify-between rounded-sm px-2 py-1 text-control text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring", current === g.name && "bg-surface-hover text-foreground")}
                >
                  {g.name}
                  <span className="text-meta text-tertiary tabular-nums">{g.topics.length}</span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="flex max-w-measure flex-col gap-6">
          {shown.map((g) => (
            <section key={g.name} id={groupId(g.name)} data-help-group={g.name} aria-labelledby={`${groupId(g.name)}-h`} className="scroll-mt-4">
              <h2 id={`${groupId(g.name)}-h`} className="mb-1 text-body font-semibold">
                {g.name}
              </h2>
              {g.topics.map((t) => (
                <Topic key={t.id} t={t} />
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

const groupId = (name: string) => `group-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

function Topic({ t }: { t: HelpTopicView }) {
  return (
    <details id={t.id} className="group scroll-mt-4 border-t border-border">
      <summary className={cn("flex cursor-pointer list-none items-center gap-2 rounded-sm py-2 text-body focus-visible:focus-ring [&::-webkit-details-marker]:hidden", TOUCH)}>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-tertiary transition-transform duration-(--dur-1) group-open:rotate-90" />
        {t.question}
      </summary>
      <div className="flex flex-col gap-2 pb-3 pl-6">
        <p className="text-pretty">{t.answer}</p>
        {t.steps.length > 0 && (
          <ol className="list-decimal pl-5 text-muted-foreground">
            {t.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        )}
        <div className="flex flex-wrap gap-2">
          {t.href && (
            <Link href={t.href} className={buttonVariants({ variant: "secondary", size: "sm" })}>
              Show me
            </Link>
          )}
          {t.tour && (
            <Link href={t.tour} className={buttonVariants({ variant: t.href ? "ghost" : "secondary", size: "sm" })}>
              Show me in the tour
            </Link>
          )}
        </div>
      </div>
    </details>
  );
}

/** Lines newer than this many days before the newest stay open; older days fold under Earlier changes. */
const OPEN_DAYS = 7;

export function WhatsNew({ lines }: { lines: WhatsNewView[] }) {
  // The day stored before this visit marks what is New; this visit then stores today.
  const seen = useSyncExternalStore(noChange, seenBefore, () => null);
  useEffect(() => {
    storeSeen(todayEastern());
  }, []);
  const latest = lines[0]?.date ?? "";
  const cut = latest ? shiftDay(latest, -OPEN_DAYS) : "";
  const days = byDay(lines);
  const recent = days.filter((d) => d.date > cut);
  const earlier = days.filter((d) => d.date <= cut);
  return (
    <div className="flex max-w-measure flex-col gap-6">
      <p className="text-meta text-muted-foreground">The dot on Help and the New marks are kept in this browser.</p>
      {recent.map((d) => (
        <Day key={d.date} d={d} seen={seen} />
      ))}
      {earlier.length > 0 && (
        <details className="group">
          <summary className={cn("flex cursor-pointer list-none items-center gap-2 rounded-sm py-1 text-body font-semibold focus-visible:focus-ring [&::-webkit-details-marker]:hidden", TOUCH)}>
            <ChevronRight aria-hidden className="size-4 text-tertiary transition-transform duration-(--dur-1) group-open:rotate-90" />
            Earlier changes
          </summary>
          <div className="mt-4 flex flex-col gap-6">
            {earlier.map((d) => (
              <Day key={d.date} d={d} seen={seen} />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

/**
 * The day stored before What is new was first opened in this page load, read once, so storing today does not clear
 * the New marks on screen (and a second mount, as React runs in development, reads the same day). A reload reads it again.
 */
let before: string | null | undefined;
const seenBefore = () => (before === undefined ? (before = seenDay()) : before);
const noChange = () => () => {};

function Day({ d, seen }: { d: { date: string; day: string; lines: WhatsNewView[] }; seen: string | null }) {
  return (
    <section aria-labelledby={`day-${d.date}`}>
      <h2 id={`day-${d.date}`} className="mb-1 text-control font-semibold text-muted-foreground">
        {d.day}
      </h2>
      <ul>
        {d.lines.map((l) => (
          <li key={l.text} className="grid gap-x-4 gap-y-0.5 border-t border-border py-2.5 @2xl:grid-cols-[11rem_minmax(0,1fr)_auto] @2xl:items-baseline">
            <span className="text-meta text-tertiary">{l.place}</span>
            <p className="text-pretty">
              {isNew(seen, l.date) && <span className="mr-1.5 text-label-xs font-semibold text-activity">New</span>}
              {l.text}
            </p>
            {l.href ? (
              <TextLink href={l.href} className={cn("justify-self-start text-meta", TOUCH, "pointer-coarse:inline-flex pointer-coarse:items-center")}>
                Show me
              </TextLink>
            ) : (
              <span />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function byDay(lines: WhatsNewView[]) {
  const out: Array<{ date: string; day: string; lines: WhatsNewView[] }> = [];
  for (const l of lines) {
    const last = out.at(-1);
    if (last?.date === l.date) last.lines.push(l);
    else out.push({ date: l.date, day: l.day, lines: [l] });
  }
  return out;
}

const shiftDay = (date: string, days: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
