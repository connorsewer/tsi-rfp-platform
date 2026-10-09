/**
 * Adapted from shadcn/ui's Marker (https://github.com/shadcn-ui/ui,
 * apps/v4/registry/base-nova/ui/marker.tsx).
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
 * Modified for TSI RFX (see NOTICE in this folder): the app's `cn`; only the separator variant,
 * as DESIGN.md's Ask "Markers" asks; the app's meta size and tertiary text in place of the small default size and
 * muted colour; the words keep to one line and truncate before the rules vanish.
 */
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cn } from "@/lib/utils";

export function Marker({ className, render, ...props }: useRender.ComponentProps<"div">) {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        className: cn(
          "group/marker relative flex min-h-4 w-full items-center gap-2 text-meta text-tertiary",
          "before:mr-1 before:h-px before:min-w-4 before:flex-1 before:bg-border after:ml-1 after:h-px after:min-w-4 after:flex-1 after:bg-border",
          className,
        ),
      },
      props,
    ),
    render,
    state: { slot: "marker" },
  });
}

export function MarkerContent({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="marker-content" className={cn("max-w-[80%] min-w-0 truncate text-center", className)} {...props} />;
}
