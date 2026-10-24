import { cn } from "@/lib/utils";
import { Tip } from "@/components/tsi/tip";
import { avatarHue, HUE_CLASS } from "@/lib/design/identity";

/**
 * One avatar for every site, its initials never under 10 px (D-292). `xs` 18 px for act bars and queue rows,
 * `sm` 20 px for table rows, `md` 22 px for the rail footer, `lg` 24 px beside a decision,
 * `xl` 32 px for a profile.
 */
const SIZE = {
  xs: "size-[18px] text-[10px]",
  sm: "size-5 text-[10px]",
  md: "size-[22px] text-[10px]",
  lg: "size-6 text-label-xs",
  xl: "size-8 text-meta",
} as const;

export type AvatarSize = keyof typeof SIZE;

/** "Nikki Parker (SME)" reads as NP: a parenthetical role is not part of the name. */
export function initials(name: string): string {
  const parts = name.replace(/\(.*?\)/g, "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]?.[0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return (first + last).toUpperCase();
}

/**
 * A person: initials on a disc in their identity hue (D-206), hashed from their id where the caller
 * has one, else from the name, so one person keeps one hue. The name travels as the accessible label, unless
 * `decorative` says the name is already printed beside it; then the disc hides from
 * assistive tech so the name isn't read twice. `label` says the person's part ("Confirms: Dani Smathers")
 * in place of the bare name, for the tip and the accessible name.
 */
export function Avatar({ name, id, size = "md", decorative = false, label, className }: { name: string; id?: string | null; size?: AvatarSize; decorative?: boolean; label?: string; className?: string }) {
  return (
    <Tip plain text={label ?? name}><span
      {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": label ?? name })}
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full font-semibold select-none", HUE_CLASS[avatarHue(id || name)].tile, SIZE[size], className)}
    >
      {initials(name)}
    </span></Tip>
  );
}
