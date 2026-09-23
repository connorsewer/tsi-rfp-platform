import { cn } from "@/lib/utils";

/** A shortcut hint on a button or in a footer. Pass the keys as the user reads them ("⌘↵", "J"). */
export function KbdHint({ children, className, onDark }: { children: React.ReactNode; className?: string; onDark?: boolean }) {
  return (
    <kbd
      className={cn(
        "kbd",
        onDark && "border-[color-mix(in_oklch,currentColor_35%,transparent)] bg-transparent text-inherit opacity-80",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
