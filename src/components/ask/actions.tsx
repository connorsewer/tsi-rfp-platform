/**
 * Adapted from AI Elements' Actions (https://github.com/vercel/ai-elements,
 * packages/elements/src/actions.tsx).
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
 * Modified for TSI RFX (see NOTICE in this folder): the row is a named group; each action is a
 * 24 px Base UI icon button in the tertiary text colour with the app's focus ring, named by its
 * label, with the app's tooltip (no provider of its own: the app's one wraps every page); `Copied`
 * swaps an icon to a check for a moment through the app's label morph.
 */
"use client";

import { Check } from "lucide-react";
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** R7: the row of quiet actions under an answer. */
export const Actions = ({ className, ...props }: ComponentProps<"div">) => <div role="group" className={cn("flex items-center gap-0.5", className)} {...props} />;

/** One action: an icon button named by its label, which its tooltip shows. */
export function Action({ label, className, ...props }: Omit<ComponentProps<typeof Button>, "aria-label" | "size" | "variant"> & { label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            className={cn("text-tertiary hover:text-foreground [&_svg:not([class*='size-'])]:size-3.5", className)}
            {...props}
          />
        }
      />
      <TooltipContent side="bottom" className="text-meta">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

/** How long a copied icon stays a check, and a second press says nothing new. */
export const COPIED_MS = 1500;

/**
 * Copy as an action: the words go on the clipboard, the icon is a check for a moment, and "Copied."
 * is said once through the panel's one polite region. A second press while the check shows copies
 * again but queues no second line (oversight's low on R7).
 */
export function CopyAction({ label, icon, text, say, className }: { label: string; icon: ReactNode; text: () => string; say: (line: string) => void; className?: string }) {
  const [copied, setCopied] = useState(false);
  // The swap morphs only once there has been a press, so a row that arrives with its turn doesn't blur in.
  const [pressed, setPressed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text());
    } catch {
      say("Couldn't copy. Select the words and copy them instead.");
      return;
    }
    if (!copied) say("Copied.");
    setCopied(true);
    setPressed(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };
  return (
    <Action label={label} onClick={() => void copy()} className={className}>
      <span key={copied ? "copied" : "copy"} aria-hidden className={cn("inline-grid", pressed && "animate-morph")}>
        {copied ? <Check className="size-3.5" /> : icon}
      </span>
    </Action>
  );
}
