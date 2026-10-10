import {
  Archive,
  ArrowRight,
  BookOpen,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleSlash,
  CircleX,
  Lock,
  OctagonX,
  RotateCcw,
  UserCheck,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { DEFAULT_ICON, type GovFamily, type GovIcon } from "./governance-map";
import { Tip } from "@/components/tsi/tip";

const ICONS: Record<GovIcon, LucideIcon> = {
  "circle-check": CircleCheck,
  "circle-dashed": CircleDashed,
  "rotate-ccw-clock": RotateCcw,
  "circle-x": CircleX,
  "octagon-x": OctagonX,
  "book-open": BookOpen,
  lock: Lock,
  "arrow-right": ArrowRight,
  archive: Archive,
  "circle-slash": CircleSlash,
  "circle-minus": CircleMinus,
  "user-check": UserCheck,
};

export function GovIconGlyph({ icon, className }: { icon: GovIcon; className?: string }) {
  const Icon = ICONS[icon];
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", className)} strokeWidth={2} />;
}

export const FAMILY_CLASS: Record<GovFamily, string> = {
  supports: "text-gov-supports bg-gov-supports-bg border-gov-supports-border",
  unverified: "text-gov-unverified bg-gov-unverified-bg border-gov-unverified-border",
  contradicts: "text-gov-contradicts bg-gov-contradicts-bg border-gov-contradicts-border",
  blocked: "text-on-gov-blocked bg-gov-blocked border-gov-blocked font-semibold",
  neutral: "text-gov-neutral bg-gov-neutral-bg border-gov-neutral-border",
};

export interface GovernanceChipProps {
  family: GovFamily;
  label: React.ReactNode;
  icon?: GovIcon;
  /** A system suggestion, not a person's decision: dashed edge, white fill, the word "suggested". */
  suggested?: boolean;
  /** The person who decided, rendered after the label. */
  by?: string | null;
  className?: string;
  title?: string;
}

/**
 * The quiet words after the label ("suggested", who decided). Design audit B17: secondary, not tertiary, which fell under
 * 4.5:1 on the neutral wash; on the blocked fill they keep the chip's own colour.
 */
const QUIET = { other: "font-normal text-muted-foreground", blocked: "font-normal" } as const;

/** DESIGN.md "Governance chip (one component, every page)". */
export function GovernanceChip({ family, label, icon, suggested, by, className, title }: GovernanceChipProps) {
  return (
    <Tip plain text={title}><span
      data-family={family}
      className={cn(
        "inline-flex h-5 max-w-full items-center gap-1 rounded-xs border pr-1.5 pl-1 text-meta leading-none whitespace-nowrap",
        FAMILY_CLASS[family],
        suggested && family !== "blocked" && "border-dashed bg-surface",
        className,
      )}
    >
      <GovIconGlyph icon={icon ?? DEFAULT_ICON[family]} />
      <span className="truncate">{label}</span>
      {suggested && <span className={QUIET[family === "blocked" ? "blocked" : "other"]}>suggested</span>}
      {by && <span className={QUIET[family === "blocked" ? "blocked" : "other"]}>{by}</span>}
    </span></Tip>
  );
}
