/**
 * One-line names people type: RFP names, issuers, intake subjects, senders (D-052). Emoji and
 * accents are kept. What goes is what can't be seen or can disguise a name: control characters,
 * zero-width characters and the right-to-left overrides that make "gpj.exe" read "exe.jpg".
 * Tabs and line breaks become spaces, and the text is capped so a name stays a name.
 */
export const NAME_MAX = 300;

const INVISIBLE = /[\u0000-\u001F\u007F-\u009F​-‍⁠﻿‪-‮⁦-⁩]/g;

export function cleanLine(value: unknown, max = NAME_MAX): string {
  const text = String(value ?? "")
    .normalize("NFC")
    .toWellFormed()
    .replace(/[\t\n\r\v\f]+/g, " ")
    // A zero-width joiner inside an emoji sequence (👩‍👩‍👧) is part of the emoji; keep it there.
    .replace(/‍(?!\p{Extended_Pictographic})/gu, "")
    .replace(INVISIBLE, (c) => (c === "‍" ? c : ""))
    .replace(/\s{2,}/g, " ")
    .trim();
  return [...text].slice(0, max).join("").trim();
}
