import { PlaceTile } from "@/components/shell/place-tile";
import { MoreMenu } from "@/components/tsi/more-menu";
import { cn } from "@/lib/utils";
import { ROLE } from "@/lib/design/roles";

/**
 * One page frame, two widths (DESIGN.md rule 2): `full` for tables, dashboards and read-and-act
 * pages, up to the content cap; `reading` for forms, settings and single cards. Every page sits on
 * the same gutter, so sibling tabs never jump width.
 */
const WIDTH = {
  reading: "max-w-split",
  full: "max-w-content-max",
} as const;

export type PageWidth = keyof typeof WIDTH;

export function PageFrame({ width = "full", className, children }: { width?: PageWidth; className?: string; children: React.ReactNode }) {
  return <div className={cn("@container flex w-full min-w-0 flex-col gap-6", WIDTH[width], className)}>{children}</div>;
}

/**
 * The page's name at 24 px (the crumb carries the place's icon), one line of facts under it, its acts
 * on the right and, when the page has views, the view switcher under the title. No intro paragraph and no guidance strip (D-360): a rule the
 * reader needs sits beside the control it governs.
 *
 * The acts follow rule 10 by shape: one `primary`, at most one `secondary`, and everything else as `more`,
 * the items of one More menu. There is no slot for a third button. Wide, the row reads More, secondary,
 * primary; narrow, the primary stays beside the title and the others wrap under it.
 */
export function PageHeader({
  title,
  meta,
  primary,
  secondary,
  more,
  moreLabel,
  morePending = false,
  nav,
  tile = false,
  small = false,
  className,
}: {
  title: React.ReactNode;
  /** One line of facts: counts, the owner, a date. Not a sentence about the page. */
  meta?: React.ReactNode;
  /** The page's one primary act (an ink button), when the charter names one. Narrow, it stays beside the title. */
  primary?: React.ReactNode;
  /** The one secondary act (a bordered button, or a menu trigger drawn as one). */
  secondary?: React.ReactNode;
  /** Every further act, as `DropdownMenuItem`s; drawn in one More menu before the secondary. */
  more?: React.ReactNode;
  /** The More menu's accessible name when "More" alone would be unclear beside another menu. */
  moreLabel?: string;
  /** An act started from the More menu is running. */
  morePending?: boolean;
  nav?: React.ReactNode;
  /** Off by default: the breadcrumb carries the place's icon on every page (DESIGN.md rules 1 and 16). */
  tile?: boolean;
  /** A detail page's title at `title-sm`, as its charter says (an intake item), not the 24 px page title. */
  small?: boolean;
  className?: string;
}) {
  const rest = (secondary || more) && (
    <>
      {more && <MoreMenu label={moreLabel} size="default" pending={morePending}>{more}</MoreMenu>}
      {secondary}
    </>
  );
  return (
    <header className={cn("flex flex-col gap-3", className)}>
      {/* D-581: the acts share the title's row and the facts line runs under both, at every width, so an act never
          moves row from page to page with the length of its facts line. The title keeps at least three fifths of the
          row; acts that do not fit in the rest wrap as one group under it, still above the facts line. */}
      <div className="flex flex-col gap-0.5">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className={cn("flex min-w-0 items-center gap-3", (primary || rest) && "grow basis-3/5")}>
            {tile && <PlaceTile />}
            <h1 className={cn("min-w-0 font-semibold text-balance", small ? "text-title-sm" : "text-page-title")}>{title}</h1>
          </div>
          {primary && rest ? (
            // The More menu and the secondary come before the primary in the source as on screen, so Tab runs left to right;
            // they share the title's row while they fit and wrap together under it when they do not. `ml-auto` keeps them at the row's end.
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {rest}
              <div className="shrink-0">{primary}</div>
            </div>
          ) : primary ? (
            <div className="shrink-0">{primary}</div>
          ) : (
            rest && <div className="flex shrink-0 flex-wrap items-center gap-2">{rest}</div>
          )}
        </div>
        {meta && <p className={ROLE.count}>{meta}</p>}
      </div>
      {nav}
    </header>
  );
}

/** A titled group inside a page: 16/22 semibold, an optional count or fact, optional actions. */
export function SectionHeading({
  title,
  meta,
  actions,
  id,
  as: Tag = "h2",
  className,
}: {
  title: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  id?: string;
  as?: "h2" | "h3";
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1", className)}>
      {/* The facts wrap under the title when both don't fit, rather than squeezing it onto two lines. */}
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <Tag id={id} className={cn("font-semibold", Tag === "h2" ? "text-title-sm" : "text-table")}>
          {title}
        </Tag>
        {meta && <span className="text-meta text-muted-foreground tabular-nums">{meta}</span>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}
