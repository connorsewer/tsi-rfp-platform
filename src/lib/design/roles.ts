/**
 * Type by role (D-292, PR 6). Each role is one class list that sets size, weight and colour together, so a part
 * takes a role instead of picking a size, a weight and a grey on its own. Sizes come from the scale in globals.css,
 * and on a phone the scale itself steps up (content 15, control and meta 14, section 17, page 26), so a role never
 * names a phone size.
 *
 * Grey is for labels (docs/ui/patterns/type.md): the words that name a value are `label`, the value a person came
 * for (a date, an owner, a setting's state) is `value`, in ink.
 */
export const ROLE = {
  /** A pill's or a chart's words, a keyboard hint: the smallest size there is. */
  caption: "text-label-xs",
  /** Secondary facts under or beside the thing they describe. */
  meta: "text-meta text-muted-foreground",
  /** The count line over a list or under a page title: what the rows shown add up to (DESIGN.md rule 5). */
  count: "text-meta text-muted-foreground tabular-nums",
  /** The word that names a value: "Deal owner", "Due". */
  label: "text-meta text-muted-foreground",
  /** The value a label names, in ink. */
  value: "text-table text-foreground",
  /** What a person reads and acts on: a row, a sentence, a question. */
  content: "text-table",
  /** The label of a control on chrome: a button, a tab, a chip, a menu item (D-292, PR 5). */
  control: "text-control font-medium",
  /** A section's or a card's title. */
  section: "text-title-sm font-semibold",
  /** A page's name. */
  page: "text-page-title font-semibold",
} as const;

export type Role = keyof typeof ROLE;
