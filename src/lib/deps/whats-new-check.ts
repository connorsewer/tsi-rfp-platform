/** D-646. A screen change adds a What is new line (D-345), or a commit says `Whats-new: none <reason>`. */

export const WHATS_NEW_FILE = "src/lib/tour/whats-new.ts";

export const isScreenFile = (file: string) =>
  /^src\/(?:app|components)\//.test(file) &&
  !file.startsWith("src/app/api/") &&
  !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file);

const ENTRY = /^\s*\{\s*date:\s*"/;

export function newEntries(base: string | null, head: string): string[] {
  const before = new Set(
    (base ?? "")
      .split("\n")
      .filter((l) => ENTRY.test(l))
      .map((l) => l.trim()),
  );
  return head.split("\n").filter((l) => ENTRY.test(l) && !before.has(l.trim()));
}

export function noneReason(messages: string[]): string | null {
  for (const message of messages) {
    const m = /^whats-new:[ \t]*none\b[ \t]*[,:;-]?[ \t]*(\S.*)$/im.exec(
      message,
    );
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
      "Add one line, at the top, for the change a person sees (CONVENTIONS.whatIsNew in src/lib/rules.ts).",
      'If no person sees a change, add a commit whose message has the line "Whats-new: none <reason>".',
    ].join("\n"),
  };
}
