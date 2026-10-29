"use client";

import { ArrowRight, Check, Compass } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Tabs } from "@base-ui/react/tabs";
import { buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { GUIDE_PARAM, GUIDE_PLACES, GUIDE_STAGES, guideStepHref, withGuide } from "@/lib/tour/guide";
import { chapter } from "@/lib/tour/steps";
import { useShellState } from "./shell-state";
import { Card } from "@/components/tsi/card";
import { cn } from "@/lib/utils";
import { PlatformKeys } from "@/components/tsi/kbd-hint";

/**
 * D-173. "How the app works", opened from the welcome, the name menu or ⌘K with `?guide=1` on any
 * page. The RFP process as one track (pick a stage to read who does it, where and what moves it
 * on), then the places around it, each with its tour. Following a link closes it.
 */
export function GuideDialog() {
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const open = params.has(GUIDE_PARAM);
  const close = () => router.replace(withGuide(pathname, params.toString(), false), { scroll: false });
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-h-[min(760px,calc(100dvh-2rem))] sm:max-w-3xl" bodyClassName="flex flex-col gap-0 overflow-hidden p-0">
        <header className="shrink-0 border-b border-border px-5 pt-5 pb-4 sm:px-6">
          <DialogTitle className="text-title">How the app works</DialogTitle>
          <DialogDescription className="mt-1 max-w-[60ch] text-table text-pretty text-muted-foreground">
            How an RFP moves from the first email to the outcome, who does each part and where. Choose a stage to read about it, or take a tour.
          </DialogDescription>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <Process />
          <Places />
        </div>
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border bg-surface-subtle px-5 py-3 sm:px-6">
          <p className="text-meta text-muted-foreground"><PlatformKeys>Ask how to do anything with ⌘K, on any page.</PlatformKeys></p>
          <Link href={guideStepHref("basics")} className={buttonVariants()}>
            Take the two-minute tour
            <ArrowRight aria-hidden className="size-3.5" />
          </Link>
        </footer>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The stages as one track of tabs; the panel under it says what the picked one is. Intake comes
 * before the RFP exists, so the track reads Intake, then the six stages the app names everywhere.
 * Base UI owns the tab roles and the arrow, Home and End keys.
 */
function Process() {
  const [at, setAt] = useState(0);
  const stage = GUIDE_STAGES[at];
  const stages = GUIDE_STAGES.length - 1;
  return (
    <section aria-labelledby="guide-process" className="px-5 pt-5 pb-6 sm:px-6">
      <h3 id="guide-process" className="text-table text-muted-foreground">
        How an RFP moves: Intake, then {stages === 6 ? "six" : stages} stages
      </h3>
      <Tabs.Root value={at} onValueChange={(v) => setAt(v as number)}>
      <Tabs.List
        aria-label="Stages of an RFP"
        activateOnFocus
        className="relative mt-4 grid grid-cols-4 gap-y-4 sm:grid-cols-7"
      >
        {/* The rail the stages sit on: drawn behind the dots, filled up to the picked stage. */}
        <span aria-hidden className="absolute top-[5px] right-[calc(100%/14)] left-[calc(100%/14)] h-px bg-border max-sm:hidden" />
        <span
          aria-hidden
          style={{ width: `${(at / (GUIDE_STAGES.length - 1)) * (100 - 100 / GUIDE_STAGES.length)}%` }}
          className="absolute top-[5px] left-[calc(100%/14)] h-px bg-foreground transition-[width] duration-(--dur-3) ease-(--ease-out-ui) max-sm:hidden"
        />
        {GUIDE_STAGES.map((s, i) => (
          <Tabs.Tab key={s.key} value={i} className="group relative flex flex-col items-center gap-2 rounded-sm px-1 pb-1 text-center outline-none focus-visible:focus-ring">
            <span
              aria-hidden
              className={cn(
                "relative size-[11px] rounded-full border transition-[background-color,border-color,scale] duration-(--dur-2) ease-(--ease-out-ui)",
                i === at ? "scale-110 border-foreground bg-foreground" : i < at ? "border-foreground bg-surface" : "border-border-strong bg-surface group-hover:border-foreground",
              )}
            />
            <span className={cn("text-table text-balance transition-colors duration-(--dur-1)", i === at ? "text-foreground" : "text-muted-foreground group-hover:text-foreground")}>{s.label}</span>
          </Tabs.Tab>
        ))}
      </Tabs.List>
      <Tabs.Panel
        key={stage.key}
        value={at}
        className="mt-5 animate-in fade-in-0 slide-in-from-bottom-1 duration-(--dur-2) ease-(--ease-out-ui) motion-reduce:slide-in-from-bottom-0"
      >
        {/* The shared card's edge; the stage keeps its own h4 under the dialog's headings, so no band. */}
        <Card as="div" bodyClassName="p-4 sm:p-5">
          <div className="flex items-baseline justify-between gap-3">
            <h4 className="text-title-sm">{stage.label}</h4>
            <span className="shrink-0 text-meta text-muted-foreground tabular-nums">
              {at === 0 ? "Before the RFP" : `Stage ${at} of ${stages}`}
            </span>
          </div>
          <p className="mt-1.5 max-w-[68ch] text-body text-pretty">{stage.what}</p>
          <dl className="mt-4 grid gap-x-6 gap-y-1 text-table sm:grid-cols-[auto_1fr] sm:gap-y-3 [&>dd]:max-sm:mb-2">
            <dt className="text-muted-foreground">Who</dt>
            <dd>{stage.who}</dd>
            <dt className="text-muted-foreground">Where</dt>
            <dd className="flex flex-wrap gap-1.5">
              {stage.where.map((w) => (
                <span key={w} className="rounded-xs bg-surface-subtle px-1.5 py-0.5 ring-1 ring-border">
                  {w}
                </span>
              ))}
            </dd>
            <dt className="text-muted-foreground">Moves on</dt>
            <dd className="flex items-center gap-1.5">
              <ArrowRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              {stage.next}
            </dd>
          </dl>
          <Link href={guideStepHref(stage.show.chapter, stage.show.step)} className={cn(buttonVariants({ variant: "outline" }), "mt-4")}>
            <Compass aria-hidden className="size-3.5" />
            Show me
          </Link>
        </Card>
      </Tabs.Panel>
      </Tabs.Root>
    </section>
  );
}

function Places() {
  const { onboarding } = useShellState();
  return (
    <section aria-labelledby="guide-places" className="border-t border-border px-5 pt-5 pb-6 sm:px-6">
      <h3 id="guide-places" className="text-table text-muted-foreground">
        Around every RFP
      </h3>
      <ul className="mt-3 grid gap-x-6 sm:grid-cols-2">
        {GUIDE_PLACES.map((p) => {
          const c = chapter(p.chapter)!;
          const done = onboarding.chaptersDone.includes(p.chapter);
          return (
            <li key={p.chapter}>
              <Link
                href={guideStepHref(p.chapter)}
                className="group -mx-2 flex items-start gap-3 rounded-sm px-2 py-2.5 outline-none transition-colors duration-(--dur-1) hover:bg-surface-hover focus-visible:focus-ring"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-body font-semibold">{p.label}</span>
                  <span className="mt-0.5 block text-table text-pretty text-muted-foreground">{p.why}</span>
                </span>
                <span className="mt-0.5 flex shrink-0 items-center gap-1 text-meta text-muted-foreground tabular-nums">
                  {done ? (
                    <>
                      <Check aria-hidden className="size-3" strokeWidth={3} />
                      Toured
                    </>
                  ) : (
                    `${c.minutes} min`
                  )}
                  <ArrowRight aria-hidden className="size-3 transition-transform duration-(--dur-1) ease-(--ease-out-ui) group-hover:translate-x-0.5" />
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
