/**
 * Adapted from AI Elements' Queue (https://github.com/vercel/ai-elements,
 * packages/elements/src/queue.tsx).
 *
 * Copyright 2023 Vercel, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * Modified for TSI RFX (see NOTICE in this folder): only the item parts are kept (no sections,
 * collapsible, scroll area, attachments or todos), as Ask queues one message; the type scale and
 * tokens are the app's (`text-meta`, `text-tertiary`, `surface-hover`), with no medium weight; the
 * remove control is a plain button that stays visible and reachable by keyboard, not one that
 * appears only on hover.
 */
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** R5: the message waiting as "Next" while a turn runs. */
export const QueueList = ({ className, ...props }: ComponentProps<"ul">) => <ul className={cn("flex flex-col", className)} {...props} />;

export const QueueItem = ({ className, ...props }: ComponentProps<"li">) => (
  <li className={cn("group flex items-center gap-2 rounded-sm bg-surface-subtle px-2 py-1 text-meta transition-colors duration-(--dur-1) hover:bg-surface-hover", className)} {...props} />
);

/** A hollow ring: waiting, not yet sent. */
export const QueueItemIndicator = ({ className, ...props }: ComponentProps<"span">) => (
  <span aria-hidden className={cn("inline-block size-2.5 shrink-0 rounded-full border border-tertiary", className)} {...props} />
);

export const QueueItemContent = ({ className, ...props }: ComponentProps<"span">) => <span className={cn("min-w-0 flex-1 truncate", className)} {...props} />;

export const QueueItemActions = ({ className, ...props }: ComponentProps<"div">) => <div className={cn("flex shrink-0 gap-1", className)} {...props} />;

export const QueueItemAction = ({ className, ...props }: ComponentProps<"button">) => (
  <button
    type="button"
    className={cn("inline-grid size-5 place-items-center rounded-xs text-tertiary hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring", className)}
    {...props}
  />
);
