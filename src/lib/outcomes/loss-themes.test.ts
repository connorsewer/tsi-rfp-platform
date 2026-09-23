import { describe, expect, it } from "vitest";
import { LOSS_THEMES } from "./lessons";
import { LOSS_THEME_LABEL, reasonWithThemes } from "./loss-themes";

describe("loss theme words", () => {
  it("each word is read back as its own theme", () => {
    for (const [theme, re] of LOSS_THEMES) expect(re.test(LOSS_THEME_LABEL[theme]), theme).toBe(true);
  });

  it("puts the picked themes ahead of the note, in a fixed order", () => {
    expect(reasonWithThemes(["incumbent", "price"], " Their rate was lower. ")).toBe("Price, Incumbent. Their rate was lower.");
    expect(reasonWithThemes([], "Scope fit.")).toBe("Scope fit.");
    expect(reasonWithThemes(["other"], "")).toBe("Other");
  });
});
