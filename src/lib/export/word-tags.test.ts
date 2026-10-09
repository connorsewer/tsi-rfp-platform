import { describe, expect, it } from "vitest";
import { normalizeText, restoreMarkers, sameWordsKey, textForMode } from "./word-tags";

const A = "9281c018-9216-40bc-92c6-03d41211f61d";
const B = "1ed2ea1f-3e4a-4363-ad69-85a2ac5d3584";

describe("sameWordsKey (G-28)", () => {
  it("takes the citation markers out, long and short", () => {
    expect(sameWordsKey(`We use RBAC. [${A}; ${B}] Access is reviewed. [${B}]`)).toBe("We use RBAC. Access is reviewed.");
    expect(sameWordsKey("We use RBAC. [S1; S2] Access is reviewed. [S2]")).toBe("We use RBAC. Access is reviewed.");
    expect(sameWordsKey(`RBAC[${A}].`)).toBe(sameWordsKey("RBAC[S1]."));
  });

  it("folds line endings, NBSP and runs of whitespace to one space", () => {
    expect(sameWordsKey("One.\r\n\r\nTwo.\rThree. Four\t five  ")).toBe("One. Two. Three. Four five");
  });

  it("folds curly quotes, primes and dashes, and keeps case and other punctuation", () => {
    expect(sameWordsKey("TSI’s ‘plan’ said “yes” „no” 5′ 6″")).toBe(`TSI's 'plan' said "yes" "no" 5' 6"`);
    expect(sameWordsKey("24‐7 – 365 — always ‑ ‒ ―")).toBe("24-7 - 365 - always - - -");
    expect(sameWordsKey("Yes, TSI does!")).not.toBe(sameWordsKey("yes, TSI does!"));
    expect(sameWordsKey("Yes, TSI does!")).not.toBe(sameWordsKey("Yes TSI does"));
  });

  it("applies NFKC", () => {
    expect(sameWordsKey("ﬁle Ｔ")).toBe("file T");
  });

  it("reads an untouched answer that went to Word and back as the same words", () => {
    const words = `TSI enforces MFA for every account. [${A}; ${B}]\r\n\r\nMethods: TOTP and FIDO2 - each “phishing‑resistant”. [${B}]`;
    // W3 working copy: markers as [S1]; what comes back is restored against the base.
    const working = normalizeText(textForMode(words, "w"));
    expect(sameWordsKey(working)).toBe(sameWordsKey(words));
    expect(sameWordsKey(restoreMarkers(working, words))).toBe(sameWordsKey(words));
    // Word's autoformat curls the quotes and turns " - " into an en dash.
    expect(sameWordsKey(working.replace(" - ", " – ").replace(/"/g, "”"))).toBe(sameWordsKey(words));
    // Clean copy: no markers at all.
    expect(sameWordsKey(textForMode(words, "s"))).toBe(sameWordsKey(words));
  });

  it("tells changed words apart", () => {
    expect(sameWordsKey("MFA for every account.")).not.toBe(sameWordsKey("MFA for all accounts."));
  });
});
