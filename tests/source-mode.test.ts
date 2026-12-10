import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { EditorView } from "@codemirror/view";
import { SourceMode } from "../src/editor/source-mode";

let source: SourceMode;
let root: HTMLElement;
let view: EditorView;
let oldClipboard: PropertyDescriptor | undefined;
let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  root = document.createElement("div"); root.id = "source-editor"; document.body.append(root);
  source = new SourceMode(root, () => {});
  view = (source as unknown as { view: EditorView }).view;
  oldClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => {
  source.destroy(); document.body.replaceChildren();
  if (oldClipboard) Object.defineProperty(navigator, "clipboard", oldClipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
});

it("configures line numbers and keeps the setting across document loads", () => {
  source.load("# Heading\n\n```js\nconst x=1\n```\n", true);
  expect(root.querySelector(".cm-lineNumbers")).toBeNull();
  source.configure({ lineNumbers: true });
  expect(root.querySelector(".cm-lineNumbers")).not.toBeNull();
  expect(root.querySelector(".source-heading-line-1")).not.toBeNull();
  expect(root.querySelectorAll(".source-fenced-line").length).toBe(3);
  source.load("# Other", true);
  expect(root.querySelector(".cm-lineNumbers")).not.toBeNull();
  source.configure({ lineNumbers: false });
  expect(root.querySelector(".cm-lineNumbers")).toBeNull();
});

it("handles Markdown formatting keys ahead of CodeMirror's default bindings", () => {
  source.load("alpha", true);
  source.selectAll();
  const press = (key: string, code: string) => {
    const event = new KeyboardEvent("keydown", { key, code, ctrlKey: true, bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  };
  press("i", "KeyI");
  expect(source.read()).toBe("*alpha*");
  press("b", "KeyB");
  expect(source.read()).toBe("***alpha***");
  press("2", "Digit2");
  expect(source.read()).toBe("## ***alpha***");
});

it("wraps and unwraps a selection while keeping the selection", () => {
  source.load("alpha beta", true);
  view.dispatch({ selection: { anchor: 0, head: 5 } });
  source.format("bold");
  expect(source.read()).toBe("**alpha** beta");
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("alpha");
  source.format("bold"); expect(source.read()).toBe("alpha beta");
  source.format("italic"); expect(source.read()).toBe("*alpha* beta");
});

it("formats selected headings without changing metadata, lists or code", () => {
  const input = "---\ntitle: Value\n---\n\nFirst\n\n- item\n\n```js\nx\n```\n\nLast\n";
  source.load(input, true); source.selectAll(); source.format(2);
  expect(source.read()).toBe("---\ntitle: Value\n---\n\n## First\n\n- item\n\n```js\nx\n```\n\n## Last\n");
});

it("toggles an ATX heading on the current line", () => {
  source.load("## Title\n", true); source.format(2);
  expect(source.read()).toBe("Title\n");
  source.format(3); expect(source.read()).toBe("### Title\n");
});

it("copies exact CRLF content by default, including virtualized text", async () => {
  const text = Array.from({ length: 300 }, (_, i) => `Paragraph ${i}`).join("\r\n\r\n") + "\r\n";
  source.load(text, true); source.selectAll(); await source.copy();
  expect(writeText).toHaveBeenCalledWith(text);
  expect(source.read()).toBe(text);
});

it("compresses only copied text and keeps protected blocks", async () => {
  const text = "---\ntitle: Meta\n\nother: yes\n---\n\n# Title\n\nParagraph\n\n```js\na\n\nb\n```\n\n$$\nx\n\ny\n$$\n\n<div>\na\n\nb\n</div>\n";
  source.load(text, true); source.configure({ copyMode: "compact" }); source.selectAll(); await source.copy();
  expect(writeText).toHaveBeenCalledWith("---\ntitle: Meta\n\nother: yes\n---\n# Title\nParagraph\n```js\na\n\nb\n```\n$$\nx\n\ny\n$$\n<div>\na\n\nb\n</div>\n");
  expect(source.read()).toBe(text);
});

it("overrides the configured copy mode for a single operation", async () => {
  const text = "# Title\n\nParagraph\n";
  source.load(text, true); source.configure({ copyMode: "compact" }); source.selectAll();
  await source.copy(false, "original"); expect(writeText).toHaveBeenLastCalledWith(text);
  await source.copy(); expect(writeText).toHaveBeenLastCalledWith("# Title\nParagraph\n");
});
it("never normalizes cut and deletes only after successful clipboard write", async () => {
  const text = "# Title\nParagraph\n";
  source.load(text, true); source.configure({ copyMode: "compact" }); source.selectAll();
  writeText.mockRejectedValueOnce(new Error("denied"));
  await expect(source.copy(true)).rejects.toThrow("denied");
  expect(source.read()).toBe(text);
  await source.copy(true);
  expect(writeText).toHaveBeenLastCalledWith(text);
  expect(source.read()).toBe("");
});

it("does not delete changed text after a delayed clipboard write", async () => {
  let resolve!: () => void;
  writeText.mockReturnValueOnce(new Promise<void>((done) => { resolve = done; }));
  source.load("alpha", true); source.selectAll();
  const cutting = source.copy(true);
  view.dispatch({ changes: { from: 5, insert: "!" } });
  resolve();
  await expect(cutting).rejects.toThrow("未执行剪切");
  expect(source.read()).toBe("alpha!");
});

it("normalizes native copy when enabled, while native cut remains exact", () => {
  const text = "# Title\n\nParagraph\n";
  source.load(text, true); source.configure({ copyMode: "compact" }); source.selectAll();
  let copied = "";
  const clipboardData = { clearData() {}, setData: (_type: string, value: string) => { copied = value; } };
  const event = new Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: clipboardData }); view.contentDOM.dispatchEvent(event);
  expect(copied).toBe("# Title\nParagraph\n");
  expect(source.read()).toBe(text);
  const cut = new Event("cut", { bubbles: true, cancelable: true });
  Object.defineProperty(cut, "clipboardData", { value: clipboardData }); view.contentDOM.dispatchEvent(cut);
  expect(copied).toBe(text);
  expect(source.read()).toBe("");
});

it("does not cut a newly loaded document even when its text is identical", async () => {
  let resolve!: () => void;
  writeText.mockReturnValueOnce(new Promise<void>((done) => { resolve = done; }));
  source.load("alpha", true); source.selectAll();
  const cutting = source.copy(true);
  source.load("alpha", true); source.selectAll();
  resolve();
  await expect(cutting).rejects.toThrow("未执行剪切");
  expect(source.read()).toBe("alpha");
});

it("toggles italic inside bold without removing bold markers", () => {
  source.load("**alpha**", true);
  view.dispatch({ selection: { anchor: 2, head: 7 } });
  source.format("italic");
  expect(source.read()).toBe("***alpha***");
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("alpha");
  source.format("italic");
  expect(source.read()).toBe("**alpha**");
});


it("offers compact copy for a single operation with normal copy kept verbatim", async () => {
  const text = "First\n\nSecond\n\n```js\na\n\nb\n```\n";
  source.load(text, true);
  expect(source.hasSelection()).toBe(false);
  source.selectAll();
  expect(source.hasSelection()).toBe(true);
  await source.copy(false, "compact");
  expect(writeText).toHaveBeenLastCalledWith("First\nSecond\n```js\na\n\nb\n```\n");
  await source.copy();
  expect(writeText).toHaveBeenLastCalledWith(text);
  expect(source.read()).toBe(text);
});

it("tidies CJK spacing without changing protected Markdown blocks", () => {
  const text = "中文English测试123\n\n```text\n中文English\n```\n\n[中文English](https://example.com)\n";
  source.load(text, true);
  source.tidy("space");
  expect(source.read()).toBe("中文 English 测试 123\n\n```text\n中文English\n```\n\n[中文English](https://example.com)\n");
  source.tidy("unspace");
  expect(source.read()).toBe(text);
  source.undo(false);
  expect(source.read()).toContain("中文 English 测试 123");
});

it("tidies selected spacing without modifying unselected lines", () => {
  source.load("中文English\n中文English", true);
  view.dispatch({ selection: { anchor: 0, head: 9 } });
  source.tidy("space");
  expect(source.read()).toBe("中文 English\n中文English");
});

it("removes excess blank lines while preserving Markdown blocks", () => {
  source.load("第一段\n\n\n第二段\n\n```\nA\n\nB\n```\n", true);
  source.tidy("blank");
  expect(source.read()).toBe("第一段\n\n第二段\n```\nA\n\nB\n```\n");
  source.undo(false);
  expect(source.read()).toBe("第一段\n\n\n第二段\n\n```\nA\n\nB\n```\n");
});

it("applies Chinese input after composition and skips protected source", () => {
  source.destroy();
  source = new SourceMode(root, () => {}, () => ({
    chinesePairs: true, quoteStyle: "original", writeCjkSpaces: true,
    chineseMarkdown: true, convertPunctuation: true,
  }));
  view = (source as unknown as { view: EditorView }).view;
  const type = source as unknown as { typeChinese: (view: EditorView, from: number, to: number, text: string, committed?: boolean) => boolean };
  source.load("中文，", true);
  expect(type.typeChinese(view, 2, 3, "，", true)).toBe(true);
  expect(source.read()).toBe("中文,");
  source.load("```\n中文，\n```", true);
  expect(type.typeChinese(view, 6, 7, "，", true)).toBe(false);
  expect(source.read()).toBe("```\n中文，\n```");
  source.load("$$\n中文，\n$$", true);
  expect(type.typeChinese(view, 5, 6, "，", true)).toBe(false);
  expect(source.read()).toBe("$$\n中文，\n$$");
  source.load("\\[\n中文，\n\\]", true);
  expect(type.typeChinese(view, 5, 6, "，", true)).toBe(false);
  source.load("---\ntitle: 中文，\n---\n\n正文", true);
  expect(type.typeChinese(view, 13, 14, "，", true)).toBe(false);
});

it("tidies table, list and quote prose while preserving inline and block code and math", () => {
  const original = "| 名称Name | 值Value |\n| --- | --- |\n| 中文English | `中文English` |\n- 中文English `中文English` $中文English$\n1. 中文English\n> 中文English\n\n```\n中文English\n```\n\n$$\n中文English\n$$\n";
  const expected = "| 名称 Name | 值 Value |\n| --- | --- |\n| 中文 English | `中文English` |\n- 中文 English `中文English` $中文English$\n1. 中文 English\n> 中文 English\n\n```\n中文English\n```\n\n$$\n中文English\n$$\n";
  source.load(original, true);
  source.tidy("space");
  expect(source.read()).toBe(expected);
  source.tidy("unspace");
  expect(source.read()).toBe(original);
});

it("protects inline code even when a selection starts inside it", () => {
  source.load("- `中文English` 中文English", true);
  view.dispatch({ selection: { anchor: 3, head: view.state.doc.length } });
  source.tidy("space");
  expect(source.read()).toBe("- `中文English` 中文 English");
});

it("marks visible source math and code for display spacing exclusion", () => {
  source.load("中文English $中文English$ 中文English\n\n$$\n中文English\n$$\n\n```\n中文English\n```\n", true);
  expect(root.querySelector(".source-math")?.textContent).toBe("$中文English$");
  expect(root.querySelectorAll(".source-math-line")).toHaveLength(3);
  expect(root.querySelectorAll(".source-fenced-line")).toHaveLength(3);
  source.load("$$ x $$\n中文English", true);
  expect(root.querySelectorAll(".source-math-line")).toHaveLength(1);
});

it("excludes indented source code from display spacing", () => {
  source.load("中文English\n\n    中文English\n", true);
  expect(root.querySelectorAll(".source-fenced-line")).toHaveLength(1);
  expect(root.querySelector(".source-fenced-line")?.textContent).toContain("中文English");
});

it("preserves reference links and ambiguous code delimiters during spacing", () => {
  const text = "[中文English]\n[中文English][引用]\n``中文English` 中文English\n- 中文English\n";
  source.load(text, true);
  source.tidy("space");
  expect(source.read()).toBe("[中文English]\n[中文English][引用]\n``中文English` 中文English\n- 中文 English\n");
});

it("aligns source tables by CJK display width and tabs to the next cell", () => {
  const text = "|列|B|\r\n|:---|---:|\r\n|中文中文|`x\\|y`|\r\n";
  source.load(text, true);
  view.dispatch({ selection: { anchor: 2 } });
  const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  view.contentDOM.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(source.read()).toBe("| 列       | B      |\r\n| :------- | -----: |\r\n| 中文中文 | `x\\|y` |\r\n");
  expect(view.state.sliceDoc(view.state.selection.main.head - 1, view.state.selection.main.head)).toBe("B");
});
