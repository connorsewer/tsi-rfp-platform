// Popups move with transitions, not keyframes, so one closed half-open turns back from where it is, as Sheet does.
// Base UI marks the first frame with data-starting-style and the way out with data-ending-style.
// Reduced motion keeps only the fade (globals.css drops scale from transition-property).

/** Menus, Select, Popover, PreviewCard: in over dur-2, out over dur-1 (DESIGN.md Motion). */
export const POPUP_MOTION =
  "transition-[opacity,scale] duration-(--dur-2) ease-out-ui data-starting-style:scale-[0.98] data-starting-style:opacity-0 data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-ending-style:duration-(--dur-1)"

/** Tooltip opens on every hover, so it only fades. */
export const TOOLTIP_MOTION =
  "transition-opacity duration-(--dur-1) ease-out-ui data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-(--dur-0) data-instant:duration-0"

/** Dialog: in over dur-3, out over dur-2. */
export const DIALOG_MOTION =
  "transition-[opacity,scale] duration-(--dur-3) ease-out-ui data-starting-style:scale-[0.98] data-starting-style:opacity-0 data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-ending-style:duration-(--dur-2)"
export const DIALOG_BACKDROP_MOTION =
  "transition-opacity duration-(--dur-3) ease-out-ui data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-(--dur-2)"

/** AlertDialog: in over dur-2, out over dur-1. */
export const ALERT_MOTION =
  "transition-[opacity,scale] duration-(--dur-2) ease-out-ui data-starting-style:scale-[0.98] data-starting-style:opacity-0 data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-ending-style:duration-(--dur-1)"
export const ALERT_BACKDROP_MOTION =
  "transition-opacity duration-(--dur-2) ease-out-ui data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-(--dur-1)"
