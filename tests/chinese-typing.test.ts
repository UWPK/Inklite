import { expect, it } from "vitest";
import { chineseInput, cjkSpaces, type ChineseOptions } from "../src/editor/chinese-typing";

const defaults: ChineseOptions = {
  chinesePairs: false, quoteStyle: "original", writeCjkSpaces: false,
  chineseMarkdown: false, convertPunctuation: false,
};

it("pairs Chinese punctuation around selected text", () => {
  expect(chineseInput("", "（", "", "内容", { ...defaults, chinesePairs: true }))
    .toEqual({ text: "（内容）", caret: 3, advance: false });
  expect(chineseInput("（内容", "）", "）", "", { ...defaults, chinesePairs: true }))
    .toEqual({ text: "", caret: 1, advance: true });
});

it("formats straight quotes while preserving English apostrophes", () => {
  const options: ChineseOptions = { ...defaults, quoteStyle: "corner", chinesePairs: true };
  expect(chineseInput("", '"', "", "", options)?.text).toBe("「」");
  expect(chineseInput("don", "'", "", "", options)).toBeUndefined();
  expect(chineseInput("「", "'", "", "", options)?.text).toBe("『』");
});

it("adds and removes optional spaces around Chinese and Latin text", () => {
  expect(cjkSpaces("中文English123测试", true)).toBe("中文 English123 测试");
  expect(cjkSpaces("中文 English123 测试", false)).toBe("中文English123测试");
  expect(chineseInput("中文", "English", "", "", { ...defaults, writeCjkSpaces: true })?.text).toBe(" English");
});

it("converts punctuation only when enabled", () => {
  expect(chineseInput("", "，", "", "", defaults)).toBeUndefined();
  expect(chineseInput("", "，", "", "", { ...defaults, convertPunctuation: true })?.text).toBe(",");
});
