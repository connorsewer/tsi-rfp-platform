import { cn } from "@/lib/utils";

const SIZE = { sm: "size-5 text-[9px]", md: "size-6 text-label-xs", lg: "size-8 text-meta" } as const;

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]?.[0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return (first + last).toUpperCase();
}

/** A person: initials on a neutral disc. The name travels as the accessible label. */
export function Avatar({ name, size = "md", className }: { name: string; size?: keyof typeof SIZE; className?: string }) {
  return (
    <span
      role="img"
      aria-label={name}
      title={name}
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full bg-avatar font-semibold text-avatar-foreground select-none", SIZE[size], className)}
    >
      {initials(name)}
    </span>
  );
}
