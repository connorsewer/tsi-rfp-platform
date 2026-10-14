"use client";

import { useId, type ReactNode } from "react";
import { PreviewCard, PreviewCardContent, PreviewCardTrigger } from "@/components/ui/preview-card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * What a citation pill says about its source, as plain text only: never markdown and never a link.
 * The tooltip draws it and screen readers hear it as the pill's description.
 */
export interface CiteTip {
  title?: string;
  detail?: string;
  quote?: string;
}

const quoted = (q: string) => `“${q}”`;

/**
 * Audit B4: one citation pill for the page and for Ask. The visible pill is the source's number
 * only; its accessible name says which source and where pressing opens it, and the tip says what it
 * is. It draws and presses; what a press does is the caller's. An `inert` pill holds its place and
 * its number while its source isn't checked yet, and presses nothing.
 */
export function CitePill({
  children,
  label,
  tip,
  pressed = false,
  inert = false,
  muted = false,
  align = "end",
  onPress,
  onPoint,
  card,
  className,
}: {
  /** The number shown: the source's rank or its order in the answer. */
  children: ReactNode;
  /** The accessible name: "Source 2. Opens in the evidence panel". */
  label: string;
  tip?: CiteTip | null;
  /** Its source is the one open in Evidence now. */
  pressed?: boolean;
  inert?: boolean;
  /** A source outside the ranked set, drawn quieter. */
  muted?: boolean;
  /** Which edge of the pill the tooltip lines up with: the page's pills sit right in wide text, Ask's in a narrow dock. */
  align?: "start" | "end";
  onPress?: () => void;
  /** Pointing at the pill, or focusing it, and leaving it. */
  onPoint?: (on: boolean) => void;
  /**
   * B4 touch (Ask): a card in place of the tooltip, opened by pointing or focus. It is only what the
   * eye sees: the tip stays the pill's spoken description, so a screen reader hears the same words.
   */
  card?: ReactNode;
  className?: string;
}) {
  const id = useId();
  const words = tip ? [tip.title, tip.detail, tip.quote && quoted(tip.quote)].filter((w): w is string => !!w) : [];
  const look = cn(
    "relative mx-px inline-flex h-5 min-w-5 -translate-y-px items-center justify-center rounded-xs border px-1 align-middle font-sans text-label-xs leading-none font-medium tabular-nums",
    "border-border-strong bg-surface text-muted-foreground",
    muted && "text-tertiary italic",
  );
  // Design audit IX-05: a pill that presses nothing is no control, so it is a span that holds its place and number, never a
  // dimmed button. Its words are read, not its number.
  if (inert)
    return (
      <span data-cite="" className={cn(look, className)}>
        <span aria-hidden>{children}</span>
        <span className="sr-only">{label}</span>
      </span>
    );
  const pill = (
    <button
      type="button"
      onClick={onPress}
      aria-label={label}
      aria-describedby={words.length ? id : undefined}
      // A pill that opens nothing ("Not available to you") is no toggle.
      aria-pressed={!onPress ? undefined : pressed}
      onPointerEnter={onPoint && (() => onPoint(true))}
      onPointerLeave={onPoint && (() => onPoint(false))}
      onFocus={onPoint && (() => onPoint(true))}
      onBlur={onPoint && (() => onPoint(false))}
      data-cite=""
      className={cn(look, "after:absolute after:-inset-1 after:content-[''] hover:border-link hover:text-link focus-visible:focus-ring", pressed && "border-link bg-selection text-link", className)}
    >
      {children}
      {/* The tip stays the pill's description for screen readers; the tooltip is its visible twin. */}
      {words.length > 0 && (
        <span id={id} className="sr-only">
          {words.join(". ")}
        </span>
      )}
    </button>
  );
  if (card)
    return (
      <PreviewCard>
        <PreviewCardTrigger delay={400} render={pill} />
        <PreviewCardContent side="bottom" align={align}>
          {card}
        </PreviewCardContent>
      </PreviewCard>
    );
  if (!words.length) return pill;
  // Audit CS3-23: the shared tooltip closes on Esc or any key, and sits at popover elevation.
  return (
    <Tooltip>
      <TooltipTrigger render={pill} />
      <TooltipContent side="bottom" align={align} className="max-w-72 flex-col items-start gap-0.5 text-left text-meta leading-5 not-italic">
        {tip?.title && <span className="font-semibold">{tip.title}</span>}
        {tip?.detail && <span className="opacity-80">{tip.detail}</span>}
        {tip?.quote && <span>{quoted(tip.quote)}</span>}
      </TooltipContent>
    </Tooltip>
  );
}
