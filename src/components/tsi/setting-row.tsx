import { cn } from "@/lib/utils";

/**
 * One row of a setting (S-15): the label, with its help under it, at the start; the control or the
 * value beside it, left-aligned, taking the rest of the width, so every card on a settings page lines up the same way.
 * Below @md the value stacks under the label, both left-aligned. Rows are `<li>`s inside a `<ul>` the
 * page draws, split by `divider`; a long value wraps in its column rather than clipping.
 *
 * `htmlFor` makes the label a real label for the control beside it.
 */
export function SettingRow({
  label,
  help,
  htmlFor,
  children,
  className,
}: {
  label: React.ReactNode;
  /** One line under the label on what it does; tertiary. */
  help?: React.ReactNode;
  /** The id of the control in the value column. */
  htmlFor?: string;
  /** The control, or the value as text: the value is ink, the words that name it are the label (grey is for labels, PR 6). */
  children: React.ReactNode;
  className?: string;
}) {
  const Label = htmlFor ? "label" : "span";
  return (
    <li className={cn("flex min-h-(--row-h) flex-col items-start gap-1 border-b border-divider py-2 text-left text-table last:border-b-0 @md:grid @md:grid-cols-[13.75rem_minmax(0,1fr)] @md:items-center @md:gap-x-4", className)}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <Label {...(htmlFor ? { htmlFor } : {})}>{label}</Label>
        {help && <span className="text-meta text-pretty text-muted-foreground">{help}</span>}
      </div>
      <div className="min-w-0 text-pretty text-foreground">{children}</div>
    </li>
  );
}
