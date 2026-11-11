import { describe, expect, it } from "vitest";
import { allowedEdits, checkable, kindOf, lettersAndDigits, nearestEdits, readableIn } from "./leak-match";

describe("lettersAndDigits", () => {
  it("folds to lower-case letters and digits, accents off", () => {
    expect(lettersAndDigits("Æsir")).toBe("aesir");
    expect(lettersAndDigits("Café, Ltd.")).toBe("cafeltd");
    expect(lettersAndDigits("(207) 555-0142")).toBe("2075550142");
  });
});

describe("nearestEdits", () => {
  it("finds the needle anywhere in the hay, with the fewest edits", () => {
    expect(nearestEdits("xxpinewoodxx", "pinewood", 2)).toBe(0);
    expect(nearestEdits("xxpinevoodxx", "pinewood", 2)).toBe(1);
    expect(nearestEdits("nothing here", "pinewood", 1)).toBe(2);
  });
});

describe("kindOf and checkable", () => {
  it("knows phone numbers, emails and words", () => {
    expect(kindOf("(207) 555-0142")).toBe("phone");
    expect(kindOf("j.avery@example.com")).toBe("email");
    expect(kindOf("Pinewood Regional Health")).toBe("words");
  });
  it("refuses words too short to search for", () => {
    expect(checkable("TSI")).toBe(false);
    expect(checkable("A-12")).toBe(false);
    expect(checkable("555-0142")).toBe(true);
    expect(checkable("Avery")).toBe(true);
  });
  it("allows no misreads up to 5 letters, then one, then about one in seven", () => {
    expect(allowedEdits(5)).toBe(0);
    expect(allowedEdits(6)).toBe(1);
    expect(allowedEdits(14)).toBe(2);
  });
});

describe("readableIn", () => {
  it("finds the words exactly, whatever the case", () => {
    expect(readableIn("Pinewood Regional Health", "client: PINEWOOD REGIONAL HEALTH, since 2019")).toBe(true);
  });
  it("finds a phone number by its digits, split across a line or spaced differently", () => {
    expect(readableIn("(207) 555-0142", "direct line (207) 555-\n0142, weekdays")).toBe(true);
    expect(readableIn("(207) 555-0142", "call 207.555.0142")).toBe(true);
    expect(readableIn("(207) 555-0142", "call 207 555 0143")).toBe(true); // one digit misread
    expect(readableIn("(207) 555-0142", "call 207 555 9999")).toBe(false);
  });
  it("finds an email by the part before the @", () => {
    expect(readableIn("j.avery@example.com", "write to j.avery at our office")).toBe(true);
  });
  it("finds words the engine misread a little, and joined across a line", () => {
    expect(readableIn("Pinewood Regional Health", "Pinevvood Regi-\nonal Hea1th")).toBe(true);
  });
  it("does not find words that are gone", () => {
    expect(readableIn("Pinewood Regional Health", "Client: ███ since 2019")).toBe(false);
  });
});
