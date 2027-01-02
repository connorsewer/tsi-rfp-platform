import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { cva, type VariantProps } from "class-variance-authority"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

const SECONDARY =
  "border-border-strong bg-surface text-foreground shadow-raised hover:bg-surface-hover aria-expanded:bg-surface-hover"

const variants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-sm border border-transparent bg-clip-padding text-control font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,scale] duration-(--dur-1) ease-out-ui outline-none select-none focus-visible:focus-ring active:not-aria-[haspopup]:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 data-pending:cursor-progress aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-ink-hover",
        secondary: SECONDARY,
        /** Same as secondary: DESIGN has one bordered button. Kept so existing calls keep working. */
        outline: SECONDARY,
        ghost:
          "text-muted-foreground hover:bg-surface-hover hover:text-foreground aria-expanded:bg-surface-hover aria-expanded:text-foreground",
        /** DESIGN.md Buttons: a destructive act is a secondary button behind a confirmation that names the consequence, never a red fill. */
        destructive: SECONDARY,
        link: "text-link underline-offset-2 hover:underline",
      },
      size: {
        default:
          "h-(--control-h) gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        xs: "h-6 gap-1 rounded-sm px-2 text-control in-data-[slot=button-group]:rounded-sm has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 rounded-sm px-2.5 text-control in-data-[slot=button-group]:rounded-sm has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        icon: "size-8 pointer-coarse:size-11",
        "icon-xs":
          "size-6 pointer-coarse:size-11 rounded-sm in-data-[slot=button-group]:rounded-sm [&_svg:not([class*='size-'])]:size-3",
        "icon-sm":
          "size-7 pointer-coarse:size-11 rounded-sm in-data-[slot=button-group]:rounded-sm",
        "icon-lg": "size-9 pointer-coarse:size-11",
      },
    },
    /**
     * On a touch screen every size but xs is 44 px tall (the default through --control-h; sm and lg by a minimum, so a
     * caller's h-auto still wraps) and an icon button 44 px square. A link-look button sits in a line of text, so it keeps
     * its size there. xs stays 24 px: it sits in tight rows, where a taller press area would reach the next row.
     */
    compoundVariants: [
      { variant: ["default", "secondary", "outline", "ghost", "destructive"], size: ["sm", "lg"], class: "pointer-coarse:min-h-11" },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

/**
 * `pending` (D-100, docs/ui/interaction.md Feedback): the Spinner leads the label, the button
 * says it's busy and ignores presses, and it keeps its look and its focus, so the person's place
 * isn't lost while the act runs. The label never changes to "Saving…".
 */
function Button({
  className,
  variant = "default",
  size = "default",
  pending,
  disabled,
  focusableWhenDisabled,
  children,
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof variants> & { pending?: boolean }) {
  return (
    <ButtonPrimitive
      data-slot="button"
      // D-373: press-areas.spec.ts leaves an xs button at its drawn 24 px (layout.md › Hit areas).
      data-size={size}
      data-variant={variant}
      data-pending={pending || undefined}
      aria-busy={pending || undefined}
      disabled={disabled || pending}
      focusableWhenDisabled={focusableWhenDisabled || (pending && !disabled)}
      className={buttonVariants({ variant, size, className })}
      {...props}
    >
      {pending && <Spinner />}
      {children}
    </ButtonPrimitive>
  )
}

/** Merged, so a link styled as a button gets the variant's border and not the base's transparent one. */
const buttonVariants = (...args: Parameters<typeof variants>) => cn(variants(...args))

export { Button, buttonVariants }
