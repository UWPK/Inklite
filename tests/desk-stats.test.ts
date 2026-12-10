import { afterEach, expect, it, vi } from "vitest";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { Schema } from "@milkdown/kit/prose/model";
import { htmlSourceStatistics, markdownSourceStatistics, richStatistics } from "../src/editor/document-stats";
import { DeskStats, writingStats } from "../src/ui/desk-stats";

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ["中文 Hello world", 2, 2, 4],
  ["hello 123 4.5 1,000", 0, 4, 4],
  ["hello-world don't U.S.A.", 0, 3, 3],
  ["中English文 2026年", 3, 2, 5],
  ["你好，世界！", 6, 0, 6],
  ["42abc abc42", 0, 2, 2],
  ["A/B C++ test_case", 0, 3, 3],
  ["１２３ ＡＢＣ", 6, 0, 6],
  ["日语かな カナ 한국어", 6, 1, 7],
  ["hello—world", 0, 2, 2],
  ["hello•world", 0, 2, 2],
  ["A€B", 1, 2, 3],
  ["a→b", 1, 2, 3],
  ["👍😀 Hello", 0, 2, 2],
])("approximates Word word count for %s", (text, chinese, english, total) => {
  expect(writingStats(text)).toMatchObject({ chinese, english, total });
});

it("uses rendered text for character and word counts", () => {
  const stats = writingStats("# 标题\n\n**Hello**", 2, 3, "标题\nHello");
  expect(stats).toMatchObject({ characters: 7, charactersNoSpaces: 7, chinese: 2, english: 1, total: 3, lines: 3, paragraphs: 2 });
});

it("counts live rich text and formula values while keeping metadata out of word totals", () => {
  const schema = new Schema({ nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "inline*" },
    text: { group: "inline" },
    inline_math: { group: "inline", inline: true, attrs: { value: {} } },
  } });
  const doc = schema.node("doc", null, [schema.node("paragraph", null, [
    schema.text("中文 "), schema.node("inline_math", { value: "x^2" }), schema.text(" Hello"),
  ])]);
  const stats = richStatistics(doc, "---\ntitle: Meta\n---\n\n");
  expect(stats).toEqual({ text: "---\ntitle: Meta\n---\n\n中文 x^2 Hello", wordText: "中文 x^2 Hello", paragraphs: 1 });
  expect(writingStats(stats.text, stats.paragraphs, stats.lines, stats.wordText).total).toBe(4);
});

it("counts Markdown bodies from the code editor tree and excludes link targets and metadata", () => {
  const source = "---\ntitle: Meta\n---\n\n# Alpha\n\n**中文测试** [English](docs/note.md) test.\n";
  const tree = markdownLanguage.parser.parse(source);
  const stats = markdownSourceStatistics(source, source, tree);
  expect(stats.paragraphs).toBe(2);
  expect(writingStats(stats.text, stats.paragraphs, stats.lines, stats.wordText).total).toBe(7);
});

it("includes text beyond an unavailable syntax tree and separates source HTML blocks", () => {
  const source = "# Alpha\n\n**中文测试** [English](docs/note.md) test.";
  const long = markdownSourceStatistics(source, source, null);
  expect(writingStats(long.text, long.paragraphs, long.lines, long.wordText).total).toBe(7);
  const html = htmlSourceStatistics("<h1>Alpha</h1><p>中文测试 <b>English</b> test.</p><style>body{}</style>");
  expect(html.paragraphs).toBe(2);
  expect(writingStats(html.text, html.paragraphs, html.lines, html.wordText).total).toBe(7);
});

it("refreshes on sustained typing without waiting for a quiet period", () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", undefined);
  document.body.innerHTML = '<div id="writing-stats"><button id="docstats"></button><dl id="docstats-popup"></dl></div>';
  let text = "";
  const stats = new DeskStats(() => ({ text }));
  for (let i = 0; i < 4; i++) {
    text += "字";
    stats.refresh();
    vi.advanceTimersByTime(100);
  }
  expect(document.querySelector("#docstats")?.textContent).toBe("3 字");
  vi.advanceTimersByTime(250);
  expect(document.querySelector("#docstats")?.textContent).toBe("4 字");
});

it("shows the total and component counts without a reading estimate", () => {
  document.body.innerHTML = '<details id="writing-stats"><summary id="docstats"></summary><dl id="docstats-popup"></dl></details>';
  new DeskStats(() => ({ text: "# 中文 Hello", wordText: "中文 Hello" }));
  document.querySelector("#writing-stats")!.dispatchEvent(new Event("pointerenter"));
  const labels = Array.from(document.querySelectorAll("#docstats-popup dt"), (el) => el.textContent);
  const values = Array.from(document.querySelectorAll("#docstats-popup dd"), (el) => el.textContent);
  expect(labels).toEqual(["字数", "字符数（不含空格）", "字符数（含空格）", "中文字符", "英文字符", "非空文本行", "非空段落"]);
  expect(values.slice(0, 5)).toEqual(["3", "7", "8", "2", "5"]);
  expect(document.querySelector("#docstats")?.textContent).toBe("3 字");
});

it.each([
  ["你好，世界！", 6, 6, 6],
  ["中文 Hello world", 4, 12, 14],
  ["👍😀 Hello", 2, 7, 8],
  ["line one\r\nline two", 4, 14, 16],
])("matches Word's observed character counts for %s", (text, total, withoutSpaces, withSpaces) => {
  expect(writingStats(text)).toMatchObject({ total, charactersNoSpaces: withoutSpaces, characters: withSpaces });
});

it("counts the same body in rich, Markdown and HTML modes", () => {
  const schema = new Schema({ nodes: {
    doc: { content: "block+" },
    heading: { content: "inline*", group: "block" },
    paragraph: { content: "inline*", group: "block" },
    text: { group: "inline" },
  } });
  const doc = schema.node("doc", null, [
    schema.node("heading", null, schema.text("标题")),
    schema.node("paragraph", null, schema.text("中文 Hello")),
  ]);
  const markdown = "---\ntitle: Meta\n---\n\n# 标题\n\n**中文** Hello\n";
  const inputs = [
    richStatistics(doc, "---\ntitle: Meta\n---\n\n"),
    markdownSourceStatistics(markdown, markdown, markdownLanguage.parser.parse(markdown)),
    htmlSourceStatistics("<h1>标题</h1><p><strong>中文</strong> Hello</p>"),
  ];
  for (const input of inputs) {
    expect(writingStats(input.text, input.paragraphs, input.lines, input.wordText)).toMatchObject({
      total: 5, characters: 10, charactersNoSpaces: 9, lines: 2, paragraphs: 2,
    });
  }
});

it.each([
  ["a $x$ b", ["a x b"]],
  ["a  \nb", ["a\nb"]],
  ["Hi &amp; bye", ["Hi & bye"]],
  ["Hello\n===", ["Hello"]],
  ["```js\ncode\n```", ["code"]],
  ["| a | b |\n|---|---|\n| c | d |", ["a", "b", "c", "d"]],
  ["`$x$`", ["$x$"]],
])("matches rich text character counts for Markdown %s", (markdown, blocks) => {
  const schema = new Schema({ nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "text*" },
    text: {},
  } });
  const doc = schema.node("doc", null, blocks.map((block) => schema.node("paragraph", null, schema.text(block))));
  const rich = richStatistics(doc, "");
  const source = markdownSourceStatistics(markdown, markdown, markdownLanguage.parser.parse(markdown));
  const count = (input: typeof rich) => writingStats(input.text, input.paragraphs, input.lines, input.wordText);
  expect(count(source)).toMatchObject({
    characters: count(rich).characters,
    charactersNoSpaces: count(rich).charactersNoSpaces,
    total: count(rich).total,
  });
});
