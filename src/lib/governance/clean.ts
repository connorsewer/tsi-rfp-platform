/**
 * Client-safe. An answer version is clean only when Run checks has read it and every flag is
 * green (D-048): an edit leaves a version with no flags that nobody has checked.
 */
export const isClean = (a: { checked: boolean; flags: readonly unknown[] }) => a.checked && a.flags.length === 0;
