/**
 * Press areas on a touch screen for a control drawn smaller than 44 px (layout.md › Hit areas, D-293): an
 * invisible ::after centred on the control. The drawn size stays, so these suit a control whose row has a set
 * height. Where the row can grow, the control grows instead (`pointer-coarse:h-11`): an ::after reaches over its
 * neighbours, and a press there goes to whichever control is drawn later, so use these only with room around.
 */
/** 44 by 44 px, for a control with clear space on every side: a corner Close, the top bar's buttons. */
export const HIT_AREA =
  "relative pointer-coarse:after:absolute pointer-coarse:after:top-1/2 pointer-coarse:after:left-1/2 pointer-coarse:after:h-[max(100%,2.75rem)] pointer-coarse:after:w-[max(100%,2.75rem)] pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2 pointer-coarse:after:content-['']";

/** 44 px tall at the control's own width, for one that sits in a line beside others. */
export const HIT_Y =
  "relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:top-1/2 pointer-coarse:after:h-[max(100%,2.75rem)] pointer-coarse:after:-translate-y-1/2 pointer-coarse:after:content-['']";
