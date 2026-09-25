/** The name a person goes by: the nickname in parentheses when there is one, else the first word. */
export const firstName = (name: string): string =>
  /\(([^)]+)\)/.exec(name)?.[1].trim().split(/\s+/)[0] ?? name.trim().split(/\s+/)[0];
