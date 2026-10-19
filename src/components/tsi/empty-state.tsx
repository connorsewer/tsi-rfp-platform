import type { LucideIcon } from "lucide-react";
import type { TileHue } from "@/lib/design/identity";
import { cn } from "@/lib/utils";
import { Card } from "./card";
import { IconTile } from "./icon-tile";

/**
 * Nothing to show (rule 14). One shape, bare on a page or inside a card's body: the section's icon
 * tile, one sentence of what is missing in muted body text, and one act (a link or a button) under it,
 * left-aligned at the content's start, never centred. A card with nothing in it keeps its band and puts
 * this in its body; an empty chart is not drawn, its card holds this instead. A view that waits on an
 * earlier step says so in the sentence and its act is the link back to that step.
 *
 * `inline` is only for a one-liner inside a list or table, where a tile would break the rows. `as="h1"`
 * is a whole page with nothing to show (not found, error): the sentence becomes its heading.
 */
type Common = {
  /** The one sentence of what is missing. */
  title: React.ReactNode;
  /** Optional second half of the sentence. */
  body?: React.ReactNode;
  /** The one act: a link or a button. Where the view has a primary act (Draft this answer, Upload files), it is that, drawn as the primary. */
  action?: React.ReactNode;
  /**
   * At most one more act, drawn after `action` as a secondary or a quiet link (rule 10: one primary and at
   * most one secondary per region). There is no slot for a third; anything else goes in a More menu or a
   * quiet link in the region it belongs to.
   */
  secondary?: React.ReactNode;
  className?: string;
};

/** The act, then the one secondary, on one row that wraps. */
function Acts({ action, secondary }: { action?: React.ReactNode; secondary?: React.ReactNode }) {
  if (!secondary) return <>{action}</>;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
      {action}
      {secondary}
    </span>
  );
}

export type EmptyStateProps =
  | (Common & {
      /** The section's icon, drawn in an icon tile. */
      icon: LucideIcon;
      /** The tile's hue: the place's (PLACE_HUE); inside an RFP and in Settings, slate. */
      hue?: TileHue;
      /** `panel` is the default shape, kept for callers that spell it. */
      variant?: "panel";
      /** `h1` when the empty state is the whole page (not found, error): the sentence is its heading, at page-title size. */
      as?: "h1";
    })
  | (Common & {
      /** One quiet line in a list or table: no tile. */
      variant: "inline";
      icon?: never;
      hue?: never;
      as?: never;
    });

export function EmptyState(props: EmptyStateProps) {
  const { title, body, className } = props;
  const action = props.action || props.secondary ? <Acts action={props.action} secondary={props.secondary} /> : null;
  const { icon, hue = "slate", as } = props;
  if (as === "h1") {
    return (
      <div className={cn("flex flex-col items-start gap-2 py-10", className)}>
        {icon && <IconTile icon={icon} hue={hue} size="md" className="mb-1" />}
        <h1 className="text-title font-semibold text-balance">{title}</h1>
        {body && <p className="max-w-md text-body text-pretty text-muted-foreground">{body}</p>}
        {action && <div className="mt-2">{action}</div>}
      </div>
    );
  }
  if (props.variant === "inline") {
    return (
      <p className={cn("flex flex-wrap items-center gap-x-1.5 py-2 text-table text-muted-foreground", className)}>
        <span>{title}</span>
        {body && <span className="text-tertiary">{body}</span>}
        {action && <span className="ml-1">{action}</span>}
      </p>
    );
  }
  return (
    <div className={cn("flex items-start gap-3 py-4", className)}>
      {icon && <IconTile icon={icon} hue={hue} />}
      <div className="flex min-w-0 flex-col items-start gap-2">
        {/* The tile is 26 px; the sentence's first line sits on its centre. */}
        <p className={cn("max-w-measure text-body text-pretty text-muted-foreground", icon && "pt-[3px]")}>
          {title}
          {body && <>{typeof title === "string" && !/[.!?:]$/.test(title) ? "." : ""} {body}</>}
        </p>
        {action}
      </div>
    </div>
  );
}

/**
 * A page whose one section has nothing in it (rule 14): the section's banded card, the sentence and its
 * act in the body. The sub-pages under System draw their empty and refused states with this, so none
 * is a bare line under the title.
 */
export function EmptyCard({ band, id, icon, title, body, action, secondary }: { band: React.ReactNode; id: string } & Pick<Extract<EmptyStateProps, { icon: LucideIcon }>, "icon" | "title" | "body" | "action" | "secondary">) {
  return (
    <Card id={id} title={band} bodyClassName="px-4">
      <EmptyState icon={icon} title={title} body={body} action={action} secondary={secondary} />
    </Card>
  );
}
