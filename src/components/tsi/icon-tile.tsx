import type { LucideIcon } from "lucide-react";
import { HUE_CLASS, type TileHue } from "@/lib/design/identity";
import { cn } from "@/lib/utils";

/**
 * D-206 icon tile: a place's or a kind of work's icon in a tinted square, beside its words.
 * A landmark, never a verdict; it is always decorative, because the words carry the meaning.
 * `xs` 22 px (rail, breadcrumb), `sm` 26 px (queue rows, card headers), `md` 30 px (page titles).
 */
const SIZE = {
  xs: "size-[22px] rounded-[6px] [&>svg]:size-3.5",
  sm: "size-[26px] rounded-sm [&>svg]:size-3.5",
  md: "size-[30px] rounded-sm [&>svg]:size-4",
} as const;

export function IconTile({ icon: Icon, hue, size = "sm", className }: { icon: LucideIcon; hue: TileHue; size?: keyof typeof SIZE; className?: string }) {
  return (
    <span aria-hidden className={cn("inline-grid shrink-0 place-items-center", SIZE[size], HUE_CLASS[hue].tile, className)}>
      <Icon />
    </span>
  );
}
