import { cn } from "@/lib/utils";

// The Signet mark (D-227): two quarter-circles and two squares on a 2×2 grid, every corner 3.5 on a
// 64 grid, the blue square top right. Ink and blue are theme tokens, so dark mode needs no second file.
// The same geometry is in public/brand/signet-mark.svg and public/brand/signet-icon.svg; change all three together.
const QUARTER = "M11.82 31H27.5A3.5 3.5 0 0 0 31 27.5V11.82A3.5 3.5 0 0 0 26.87 8.37A23 23 0 0 0 8.37 26.87A3.5 3.5 0 0 0 11.82 31Z";

export function SignetMark({ className, label }: { className?: string; label?: string }) {
  return (
    <svg
      viewBox="8 8 48 48"
      className={cn("shrink-0", className)}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      <path d={QUARTER} className="fill-ink" />
      <rect x="33" y="8" width="23" height="23" rx="3.5" className="fill-blue-600" />
      <path d={QUARTER} transform="rotate(180 32 32)" className="fill-ink" />
      <rect x="8" y="33" width="23" height="23" rx="3.5" className="fill-ink" />
    </svg>
  );
}
