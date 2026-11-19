"use client";

import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { useRef, type ComponentProps, type FocusEvent, type PointerEvent, type TouchEvent } from "react";

/** How long a pointer rests on a link before its page is fetched ahead: a pass across the rail fetches nothing. */
const INTENT_MS = 80;

/**
 * D-556. Every link in the app. A link fetches its page ahead when a person points at it, touches it or
 * moves focus to it, never because it came into view. Next's own default fetched every link on screen:
 * opening Today sent 35 requests, each rebuilding the rail on the one server thread every person waits on.
 * `prefetch` still passes through for a link that must be ready before anyone points at it.
 * ESLint bans importing `next/link` anywhere else.
 */
export default function Link({ prefetch, onPointerEnter, onPointerLeave, onFocus, onTouchStart, ...props }: ComponentProps<typeof NextLink>) {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const href = typeof props.href === "string" ? props.href : null;
  const ahead = () => {
    if (href && prefetch !== false) router.prefetch(href);
  };
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  if (prefetch === true) return <NextLink prefetch {...props} onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave} onFocus={onFocus} onTouchStart={onTouchStart} />;
  return (
    <NextLink
      {...props}
      prefetch={false}
      onPointerEnter={(e: PointerEvent<HTMLAnchorElement>) => {
        onPointerEnter?.(e);
        if (e.pointerType !== "mouse") return;
        cancel();
        timer.current = setTimeout(ahead, INTENT_MS);
      }}
      onPointerLeave={(e: PointerEvent<HTMLAnchorElement>) => {
        onPointerLeave?.(e);
        cancel();
      }}
      onTouchStart={(e: TouchEvent<HTMLAnchorElement>) => {
        onTouchStart?.(e);
        ahead();
      }}
      onFocus={(e: FocusEvent<HTMLAnchorElement>) => {
        onFocus?.(e);
        ahead();
      }}
    />
  );
}
