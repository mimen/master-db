import { expect, test } from "bun:test";
import { cutText } from "./cut-text";

test("cuts at the limit, and leaves out an emoji that straddles it", () => {
  expect(cutText("abcdef", 3)).toBe("abc");
  expect(cutText("ab", 3)).toBe("ab");
  expect(cutText("ab\u{1F600}cd", 3)).toBe("ab");
  expect(cutText("ab\u{1F600}cd", 4)).toBe("ab\u{1F600}");
  expect(cutText("", 3)).toBe("");
  expect(cutText("\u{1F600}", 0)).toBe("");
});
