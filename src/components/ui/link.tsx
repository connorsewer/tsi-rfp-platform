"use client";

import NextLink from "next/link";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { useContext, useEffect, useRef, type ComponentProps, type FocusEvent, type PointerEvent } from "react";
import { useTeamFeatures } from "@/components/policy/policy-provider";
import { shownHref } from "@/lib/shell/team-features";

/** How long a pointer, a finger or focus rests on a link before its page is fetched ahead: a pass across the rail, a swipe through a list or focus moving through a menu fetches nothing. */
const INTENT_MS = 80;

/**
 * D-556. Every link in the app. A link fetches its page ahead when a person rests a pointer or a finger on it,
 * or focus stays on it, never because it came into view. Next's own default fetched every link on screen:
 * opening Today sent 35 requests, each rebuilding the rail on the one server thread every person waits on.
 * A touch that turns into a scroll is cancelled by the browser (pointercancel), so swiping a list fetches nothing.
 * A press starts the fetch at once: a mouse button going down, or a finger lifting from a tap, comes before the click
 * that changes page, so the page is on its way that much sooner.
 * A link that opens a new tab fetches nothing: the new tab loads its own page.
 * `prefetch` still passes through for a link that must be ready before anyone points at it.
 * ESLint bans importing `next/link` anywhere else.
 * D-636: with the team features off, a link to a hidden page is not drawn, so no page can send a person to one (D-619).
 */
export default function Link({ prefetch, onPointerEnter, onPointerLeave, onPointerDown, onPointerUp, onPointerCancel, onFocus, onBlur, ...props }: ComponentProps<typeof NextLink>) {
  // The router as Next's own Link reads it: absent outside the app (a unit test rendering one component), where nothing is fetched.
  // A private Next path: if an upgrade moves it, the context reads null and nothing is fetched ahead, silently. The hover
  // test in tests/e2e/request-budget.spec.ts is the guard.
  const router = useContext(AppRouterContext);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const team = useTeamFeatures();
  // A link that leaves the page before its wait is up fetches nothing.
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  if (typeof props.href === "string" && shownHref(props.href, team) === null) return null;
  const href = typeof props.href === "string" && props.target !== "_blank" && prefetch !== false ? props.href : null;
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const now = () => {
    cancel();
    if (href) router?.prefetch(href);
  };
  const soon = () => {
    cancel();
    if (href && router) timer.current = setTimeout(() => router?.prefetch(href), INTENT_MS);
  };
  if (prefetch === true) return <NextLink prefetch {...props} onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel} onFocus={onFocus} onBlur={onBlur} />;
  return (
    <NextLink
      {...props}
      prefetch={false}
      onPointerEnter={(e: PointerEvent<HTMLAnchorElement>) => {
        onPointerEnter?.(e);
        if (e.pointerType === "mouse") soon();
      }}
      onPointerDown={(e: PointerEvent<HTMLAnchorElement>) => {
        onPointerDown?.(e);
        if (e.pointerType === "mouse") now();
        else soon();
      }}
      onPointerUp={(e: PointerEvent<HTMLAnchorElement>) => {
        onPointerUp?.(e);
        // A finger that lifts without the browser taking it over for a scroll is a tap.
        if (e.pointerType !== "mouse" && timer.current) now();
      }}
      onPointerLeave={(e: PointerEvent<HTMLAnchorElement>) => {
        onPointerLeave?.(e);
        cancel();
      }}
      onPointerCancel={(e: PointerEvent<HTMLAnchorElement>) => {
        onPointerCancel?.(e);
        cancel();
      }}
      onFocus={(e: FocusEvent<HTMLAnchorElement>) => {
        onFocus?.(e);
        soon();
      }}
      onBlur={(e: FocusEvent<HTMLAnchorElement>) => {
        onBlur?.(e);
        cancel();
      }}
    />
  );
}
