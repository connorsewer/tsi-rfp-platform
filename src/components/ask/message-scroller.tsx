/**
 * Adapted from shadcn/ui's MessageScroller (https://github.com/shadcn-ui/ui,
 * apps/v4/registry/base-nova/ui/message-scroller.tsx), over `@shadcn/react/message-scroller`.
 *
 * MIT License
 *
 * Copyright (c) 2023 shadcn
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 *
 * Modified for TSI RFX (see NOTICE in this folder): the app's `cn` and Base UI `Button`; the log
 * keeps its role but is never a live region, since the panel's one polite region already says each
 * finished paragraph once (review finding 3); the jump back to the latest fades and rises over the
 * app's motion tokens with ease-out both ways (no slide or scale under reduced motion), uses the
 * button radius rather than a pill, and names itself in the app's words.
 */
"use client";

import { MessageScroller as MessageScrollerPrimitive } from "@shadcn/react/message-scroller";
import { ArrowDown } from "lucide-react";
import type * as React from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

function MessageScrollerProvider(props: React.ComponentProps<typeof MessageScrollerPrimitive.Provider>) {
  return <MessageScrollerPrimitive.Provider {...props} />;
}

function MessageScroller({ className, ...props }: React.ComponentProps<typeof MessageScrollerPrimitive.Root>) {
  return <MessageScrollerPrimitive.Root data-slot="message-scroller" className={cn("group/message-scroller relative flex min-h-0 flex-col overflow-hidden", className)} {...props} />;
}

function MessageScrollerViewport({ className, ...props }: React.ComponentProps<typeof MessageScrollerPrimitive.Viewport>) {
  return (
    <MessageScrollerPrimitive.Viewport
      data-slot="message-scroller-viewport"
      // Upstream's scrollbar-thumb/track-transparent aren't utilities here and Tailwind drops them silently: the scrollbar-color they stand for, written out (review on #459).
      className={cn(
        "size-full min-h-0 min-w-0 scroll-fade-b scrollbar-thin scrollbar-gutter-stable overflow-y-auto overscroll-contain contain-content data-autoscrolling:[scrollbar-color:transparent_transparent] data-pending-scroll:invisible",
        className,
      )}
      {...props}
    />
  );
}

function MessageScrollerContent({ className, ...props }: React.ComponentProps<typeof MessageScrollerPrimitive.Content>) {
  return <MessageScrollerPrimitive.Content data-slot="message-scroller-content" aria-live="off" className={cn("flex h-max min-h-full flex-col gap-6", className)} {...props} />;
}

function MessageScrollerItem({ className, scrollAnchor = false, ...props }: React.ComponentProps<typeof MessageScrollerPrimitive.Item>) {
  return <MessageScrollerPrimitive.Item data-slot="message-scroller-item" scrollAnchor={scrollAnchor} className={cn("min-w-0 shrink-0 [contain-intrinsic-size:auto_10rem] [content-visibility:auto]", className)} {...props} />;
}

/** Shows only while the person has scrolled up from the latest; a press goes back down (DESIGN.md Ask, "The new question stays in view"). It sits at the inline end, not the centre: a card's buttons start at the inline start, so the float never covers Dismiss. */
function MessageScrollerButton({ className, ...props }: Omit<React.ComponentProps<typeof MessageScrollerPrimitive.Button>, "direction" | "render" | "children">) {
  return (
    <MessageScrollerPrimitive.Button
      data-slot="message-scroller-button"
      direction="end"
      aria-label="Back to the latest"
      className={cn(
        "absolute inset-e-4 bottom-3 shadow-raised transition-[opacity,translate] duration-(--dur-2) ease-out-ui data-[active=false]:pointer-events-none data-[active=false]:translate-y-1 data-[active=false]:opacity-0 data-[active=false]:duration-[calc(var(--dur-2)*0.75)] motion-reduce:data-[active=false]:translate-y-0",
        className,
      )}
      render={<Button variant="secondary" size="icon-sm" />}
      {...props}
    >
      <ArrowDown aria-hidden className="size-4" />
    </MessageScrollerPrimitive.Button>
  );
}

export { MessageScrollerProvider, MessageScroller, MessageScrollerViewport, MessageScrollerContent, MessageScrollerItem, MessageScrollerButton };
