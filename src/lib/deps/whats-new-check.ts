/**
 * D-646. A change to a screen adds a line to `LINES` in `src/lib/tour/whats-new.ts` (D-345), or one of its
 * commits says why nobody sees it, with the trailer `Whats-new: none <reason>`. `npm run check:push` runs it
 * against the branch's merge base with main (scripts/push-check.ts), so a line another PR brought in by a merge
 * of main never counts for this one.
 */

export const WHATS_NEW_FILE = "src/lib/tour/whats-new.ts";

/** Files under the app's pages and components, without tests and API routes, which no person sees. */
export const isScreenFile = (file: string) =>
  /^src\/(?:app|components)\//.test(file) &&
  !file.startsWith("src/app/api/") &&
  !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file);

const ENTRY = /^\s*\{\s*date:\s*"/;

/** Lines of `LINES` in `head` that `base` does not have, by their text: a line that only moved is not new. */
export function newEntries(base: string | null, head: string): string[] {
  const before = new Set(
    (base ?? "").split("\n").filter((l) => ENTRY.test(l)).map((l) => l.trim()),
  );
  return head
    .split("\n")
    .filter((l) => ENTRY.test(l) && !before.has(l.trim()));
}

/** The reason in a `Whats-new: none <reason>` line of any of the messages; null when there is none or no reason. */
export function noneReason(messages: string[]): string | null {
  for (const message of messages) {
    const m = /^whats-new:[ \t]*none\b[ \t]*[,:;-]?[ \t]*(\S.*)$/im.exec(message);
    if (m) return m[1].trim();
  }
  return null;
}

export function decideWhatsNew(change: {
  files: string[];
  base: string | null;
  head: string;
  messages: string[];
}): { ok: boolean; reason: string } {
  const screens = change.files.filter(isScreenFile);
  if (screens.length === 0)
    return { ok: true, reason: "No screen file changed." };
  if (newEntries(change.base, change.head).length > 0)
    return { ok: true, reason: "A What is new line is added." };
  const why = noneReason(change.messages);
  if (why) return { ok: true, reason: `Whats-new: none (${why}).` };
  const named =
    screens.length > 3
      ? `${screens.slice(0, 3).join(", ")} and ${screens.length - 3} more`
      : screens.join(", ");
  return {
    ok: false,
    reason: [
      `This change edits screen files (${named}) but adds no line to LINES in ${WHATS_NEW_FILE}.`,
      "Add one line, at the top, for the change a person sees (AGENTS.md, What is new).",
      'If no person sees a change, add a commit whose message has the line "Whats-new: none <reason>".',
    ].join("\n"),
  };
}
