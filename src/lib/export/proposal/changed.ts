/**
 * D-265. What Draft › Proposal sends when it saves: only what this page changed since it last loaded
 * or saved. The save keeps everything it isn't sent, so a tab left open doesn't put back what
 * someone else changed since (an autosave would otherwise do it a moment after any keystroke).
 */

export interface PageChoices {
  template: string;
  cover: string;
  lockup: string;
  answers: string;
  fields: Record<string, string>;
  summary?: { on: boolean; pages: number | null };
}

export type ChangedChoices = Partial<Omit<PageChoices, "fields">> & { fields?: Record<string, string> };

export function changedSince(base: PageChoices, now: PageChoices): ChangedChoices {
  const out: ChangedChoices = {};
  for (const k of ["template", "cover", "lockup", "answers"] as const) if (now[k] !== base[k]) out[k] = now[k];
  const fields = Object.fromEntries(Object.entries(now.fields).filter(([k, v]) => v !== (base.fields[k] ?? "")));
  if (Object.keys(fields).length) out.fields = fields;
  if (now.summary && (now.summary.on !== base.summary?.on || now.summary.pages !== base.summary?.pages)) out.summary = now.summary;
  return out;
}

export const nothingChanged = (c: ChangedChoices) => Object.keys(c).length === 0;
