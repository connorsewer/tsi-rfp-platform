/**
 * Design audit RF-23: a long excerpt ends on a whole word. Cuts at the last space
 * before `max` (unless that throws away more than a fifth of it), with no ellipsis:
 * callers add their own.
 */
export function clipAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const space = text.lastIndexOf(" ", max);
  return (space > max * 0.8 ? text.slice(0, space) : text.slice(0, max)).replace(/[\s,;:]+$/, "");
}
