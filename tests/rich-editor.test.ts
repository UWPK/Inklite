import { afterEach, expect, it, vi } from "vitest";
import { editorViewCtx, remarkCtx } from "@milkdown/kit/core";
import type { Editor } from "@milkdown/kit/core";
import { NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { CellSelection } from "@milkdown/kit/prose/tables";
import { createEditor } from "../src/editor/milkdown";
import { docToMarkdown, markdownToDoc } from "../src/editor/serializer";
import { docToHtml } from "../src/editor/html-serializer";
import { buildPrintHtml } from "../src/export/academic-print";
import { closeTableDialog, insertTable, showTableDialog } from "../src/editor/table";
import { flushMath, insertMath } from "../src/editor/math";
import { bracketMathForPandoc } from "../src/editor/latex-brackets";
import { undo } from "@milkdown/kit/prose/history";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { markdownSourceStatistics, richStatistics } from "../src/editor/document-stats";
import { writingStats } from "../src/ui/desk-stats";

let editor: Editor | undefined;
afterEach(async () => { await editor?.destroy(); editor = undefined; document.body.replaceChildren(); });
async function mount(markdown: string, onChange?: () => void) {
  const root = document.createElement("div"); document.body.append(root);
  return editor = await createEditor({ root, initial: markdown, onChange });
}

function editInline() {
  document.querySelector(".desk-math-inline .desk-math-preview")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
}

it("keeps inline math in reading mode on click and closes in-place editing on blur", async () => {
  const ed = await mount("Left $x$ right\n");
  const root = document.querySelector<HTMLElement>("#write")!;
  const preview = root.querySelector<HTMLElement>(".desk-math-preview")!;
  const rendered = preview.firstChild;
  const input = root.querySelector("textarea")!;
  preview.click();
  expect(input.hidden).toBe(true);
  editInline();
  expect(document.activeElement).toBe(input);
  expect(root.querySelector(".desk-math-actions")).toBeNull();
  root.focus();
  expect(input.hidden).toBe(true);
  expect(preview.firstChild).toBe(rendered);
  expect(docToMarkdown(ed).trim()).toBe("Left $x$ right");
});

it("round trips inline and block math and keeps their LaTeX editable", async () => {
  const ed = await mount("Euler $e^{i\\pi}+1=0$.\n\n$$\n\\ce{H2O}\n$$\n");
  expect(docToMarkdown(ed)).toContain("$e^{i\\pi}+1=0$");
  expect(docToMarkdown(ed)).toContain("\\ce{H2O}");
  const math = document.querySelector<HTMLElement>(".desk-math-inline")!;
  expect(math.querySelector(".katex")).not.toBeNull();
  editInline();
  const input = math.querySelector("textarea")!;
  input.value = "x^2"; input.dispatchEvent(new Event("input", { bubbles: true }));
  expect(docToMarkdown(ed)).toContain("$x^2$");
  flushMath(ed);
  expect(input.hidden).toBe(false);
  expect(docToMarkdown(ed)).toContain("$x^2$");
});

it("reports document changes without serializing and sets the editable root id", async () => {
  let changes = 0;
  const ed = await mount("Hello\n", () => changes++);
  ed.action((ctx) => { const view = ctx.get(editorViewCtx); expect(view.dom.id).toBe("write"); view.dispatch(view.state.tr.insertText("!", 1)); });
  expect(changes).toBe(1);
});

it("inserts tables and appends a row with Tab in the final cell", async () => {
  const ed = await mount("\n");
  insertTable(ed, 2, 2);
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    expect(view.state.doc.firstChild?.type.name).toBe("table");
    let last = 0;
    view.state.doc.descendants((node, pos) => { if (node.type.name === "table_cell") last = pos; });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, last + 2)));
    const handled = view.someProp("handleKeyDown", (handler) => handler(view, new KeyboardEvent("keydown", { key: "Tab" })));
    expect(handled).toBe(true);
    expect(view.state.doc.firstChild?.childCount).toBe(3);
  });
});

it("converts typed inline math", async () => {
  const ed = await mount("$x\n");
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const pos = 3;
    const handled = view.someProp("handleTextInput", (handler) => handler(view, pos, pos, "$", () => view.state.tr));
    expect(handled).toBe(true);
    expect(view.state.doc.firstChild?.firstChild?.type.name).toBe("inline_math");
  });
  expect(docToMarkdown(ed)).toContain("$x$");
});

it("sanitizes HTML tables and preserves values across merged cells", async () => {
  const ed = await mount("\n");
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const html = '<table><tr><th colspan="2"><b>Header</b></th><th rowspan="2">Keep</th></tr><tr><td>One</td><td>Two<script>evil()</script></td></tr><tr><td>Three</td><td>Four</td><td>Five</td></tr></table>';
    const event = { clipboardData: { getData: (type: string) => type === "text/html" ? html : "" }, preventDefault() {} } as unknown as ClipboardEvent;
    expect(view.someProp("handlePaste", (handler) => handler(view, event, undefined as never))).toBe(true);
    const table = view.state.doc.firstChild!;
    expect(table.type.name).toBe("table");
    expect(table.childCount).toBe(3);
    expect(table.child(0).childCount).toBe(3);
    expect(table.child(1).childCount).toBe(3);
  });
  const md = docToMarkdown(ed);
  for (const value of ["Header", "Keep", "One", "Two", "Three", "Four", "Five"]) expect(md).toContain(value);
  expect(md).not.toContain("evil");
});

it("pastes an HTML grid at a table caret", async () => {
  const ed = await mount("\n");
  insertTable(ed, 2, 2);
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
    const html = '<table><tr><td colspan="2">First</td></tr><tr><td>Second</td><td>Third</td></tr></table>';
    const event = { clipboardData: { getData: (type: string) => type === "text/html" ? html : "" }, preventDefault() {} } as unknown as ClipboardEvent;
    expect(view.someProp("handlePaste", (handler) => handler(view, event, undefined as never))).toBe(true);
  });
  const md = docToMarkdown(ed);
  expect(md).toContain("First"); expect(md).toContain("Second"); expect(md).toContain("Third");
});

it("preserves multiple text blocks within a pasted cell", async () => {
  const ed = await mount("\n");
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const html = '<table><tr><td><p>Line one</p><p>Line two</p></td></tr></table>';
    const event = { clipboardData: { getData: (type: string) => type === "text/html" ? html : "" }, preventDefault() {} } as unknown as ClipboardEvent;
    expect(view.someProp("handlePaste", (handler) => handler(view, event, undefined as never))).toBe(true);
  });
  const md = docToMarkdown(ed); expect(md).toContain("Line one"); expect(md).toContain("Line two");
});

it("keeps the full pasted grid when a single cell is selected", async () => {
  const ed = await mount("\n"); insertTable(ed, 2, 2);
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    let first = -1;
    view.state.doc.descendants((node, pos) => { if (first < 0 && node.type.name === "table_header") first = pos; });
    view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, first)));
    const html = '<table><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table>';
    const event = { clipboardData: { getData: (type: string) => type === "text/html" ? html : "" }, preventDefault() {} } as unknown as ClipboardEvent;
    expect(view.someProp("handlePaste", (handler) => handler(view, event, undefined as never))).toBe(true);
  });
  const md = docToMarkdown(ed); for (const value of ["A", "B", "C", "D"]) expect(md).toContain(value);
});
it("pastes a grid into a selected rectangle without changing other cells", async () => {
  const ed = await mount("| H1 | H2 | H3 |\n| --- | --- | --- |\n| a | b | untouched |\n| c | d | untouched2 |\n");
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const positions: number[] = [];
    view.state.doc.descendants((node, pos) => { if (node.type.name === "table_cell") positions.push(pos); });
    view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, positions[0], positions[4])));
    const html = '<table><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table>';
    const event = { clipboardData: { getData: (type: string) => type === "text/html" ? html : "" }, preventDefault() {} } as unknown as ClipboardEvent;
    expect(view.someProp("handlePaste", (handler) => handler(view, event, undefined as never))).toBe(true);
    const table = view.state.doc.firstChild!;
    expect(table.childCount).toBe(3);
    expect(table.child(1).childCount).toBe(3);
    expect(Array.from({ length: 3 }, (_, i) => table.child(1).child(i).textContent)).toEqual(["A", "B", "untouched"]);
    expect(Array.from({ length: 3 }, (_, i) => table.child(2).child(i).textContent)).toEqual(["C", "D", "untouched2"]);
    expect(table.type.validContent(table.content)).toBe(true);
  });
});
it("updates formula edits live and groups an edit session into one undo", async () => {
  let changes = 0;
  const ed = await mount("$x$\n", () => changes++);
  const open = () => { editInline(); return document.querySelector<HTMLTextAreaElement>(".desk-math-input")!; };
  let input = open();
  input.value = "xy"; input.dispatchEvent(new Event("input", { bubbles: true }));
  input.value = "xyz"; input.dispatchEvent(new Event("input", { bubbles: true }));
  expect(changes).toBe(2);
  expect(docToMarkdown(ed)).toContain("$xyz$");
  flushMath(ed);
  expect(input.hidden).toBe(false);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
  expect(changes).toBe(2);
  expect(docToMarkdown(ed)).toContain("$xyz$");
  ed.action((ctx) => { const view = ctx.get(editorViewCtx); expect(undo(view.state, view.dispatch)).toBe(true); });
  expect(docToMarkdown(ed)).toContain("$x$");
  input = open(); input.value = "escaped"; input.dispatchEvent(new Event("input", { bubbles: true }));
  const beforeEscape = changes;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(changes).toBe(beforeEscape);
  expect(docToMarkdown(ed)).toContain("$escaped$");
});

it("prevents line breaks in inline math and leaves IME keys alone", async () => {
  const ed = await mount("$x$\n");
  editInline();
  const input = document.querySelector<HTMLTextAreaElement>(".desk-math-input")!;
  const enter = new KeyboardEvent("keydown", { key: "Enter", cancelable: true }); input.dispatchEvent(enter);
  expect(enter.defaultPrevented).toBe(true);
  const composing = new KeyboardEvent("keydown", { key: "Enter", isComposing: true, cancelable: true }); input.dispatchEvent(composing);
  expect(composing.defaultPrevented).toBe(false);
  input.value = "x\ny"; flushMath(ed);
  expect(docToMarkdown(ed)).toContain("$x y$");
});

it("toggles task checkboxes and serializes them", async () => {
  const ed = await mount("- [ ] Task\n");
  const checkbox = document.querySelector<HTMLInputElement>(".desk-task-checkbox")!;
  expect(checkbox).not.toBeNull(); checkbox.click();
  expect(docToMarkdown(ed)).toContain("[x] Task");
});

it("supports keyboard selection in the table grid", async () => {
  const ed = await mount("\n");
  ed.action((ctx) => { showTableDialog(ctx.get(editorViewCtx)); });
  const active = document.activeElement as HTMLElement;
  active.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  expect(document.querySelector(".desk-table-size")?.textContent).toBe("2 行 × 3 列");
  (document.activeElement as HTMLElement).click();
  ed.action((ctx) => { const table = ctx.get(editorViewCtx).state.doc.firstChild!; expect(table.childCount).toBe(2); expect(table.firstChild?.childCount).toBe(3); });
});

it("changes the code language and returns focus to the editable code", async () => {
  const ed = await mount("```sh\necho hello\n```\n");
  const view = ed.action((ctx) => ctx.get(editorViewCtx));
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
  const button = document.querySelector<HTMLButtonElement>(".desk-code-language")!;

  expect(button.textContent).toBe("sh");
  button.click();
  expect(button.getAttribute("aria-expanded")).toBe("true");
  const choices = Array.from(document.querySelectorAll<HTMLButtonElement>(".context-menu-item"));
  expect(choices.some((choice) => choice.textContent === "sh")).toBe(true);
  choices.find((choice) => choice.textContent === "JavaScript")!.click();

  expect(document.querySelector(".context-menu")).toBeNull();
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(button.textContent).toBe("JavaScript");
  expect(document.activeElement).toBe(view.dom);
  expect(view.state.selection.from).toBe(1);
  expect(docToMarkdown(ed)).toContain("```javascript\necho hello\n```");
  view.dispatch(view.state.tr.insertText("# "));
  expect(docToMarkdown(ed)).toContain("```javascript\n# echo hello\n```");
});

it("lets a click in the code dismiss the language menu and cleans up on destroy", async () => {
  const ed = await mount("```text\nhello\n```\n");
  const button = document.querySelector<HTMLButtonElement>(".desk-code-language")!;
  const code = document.querySelector(".desk-code-block code")!;
  button.click();
  const pointer = new Event("pointerdown", { bubbles: true, cancelable: true });
  expect(code.dispatchEvent(pointer)).toBe(true);
  expect(document.querySelector(".context-menu")).toBeNull();
  expect(button.getAttribute("aria-expanded")).toBe("false");

  button.click();
  await ed.destroy();
  editor = undefined;
  expect(document.querySelector(".context-menu")).toBeNull();
});
it("loads highlighting on demand without altering code content", async () => {
  const ed = await mount("```javascript\nconst number = 42;\n```\n");
  await vi.waitFor(() => expect(document.querySelector(".desk-code-block .hljs-keyword")).not.toBeNull());
  expect(docToMarkdown(ed)).toContain("const number = 42;");
});
it("opens newly inserted blank formulas, but not existing formulas on load", async () => {
  const ed = await mount("$x$\n");
  expect(document.querySelector<HTMLTextAreaElement>(".desk-math-input")!.hidden).toBe(true);
  insertMath(ed, false);
  expect(document.activeElement).toBe(document.querySelectorAll(".desk-math-input")[0]);
  expect((document.activeElement as HTMLTextAreaElement).hidden).toBe(false);
});

it("never converts currency-like text into math", async () => {
  const ed = await mount("\n");
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    view.dispatch(view.state.tr.insertText("$5 and", 1));
    const pos = view.state.selection.from;
    const handled = view.someProp("handleTextInput", (handler) => handler(view, pos, pos, "$", () => view.state.tr));
    expect(handled).not.toBe(true);
    view.dispatch(view.state.tr.insertText("$10", pos));
    expect(view.state.doc.textContent).toBe("$5 and$10");
    expect(view.state.doc.firstChild?.childCount).toBe(1);
  });
});

it("handles adjacent formulas without matching across another atom", async () => {
  const ed = await mount("\n");
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx), schema = view.state.schema;
    const atom = schema.nodes.inline_math.create({ value: "x" });
    const paragraph = schema.nodes.paragraph.create(null, [schema.text("$old "), atom, schema.text(" y")]);
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, paragraph));
    let pos = view.state.doc.content.size - 1;
    expect(view.someProp("handleTextInput", (handler) => handler(view, pos, pos, "$", () => view.state.tr))).not.toBe(true);
    expect(view.state.doc.firstChild?.child(1).type.name).toBe("inline_math");
    const adjacent = schema.nodes.paragraph.create(null, [schema.nodes.inline_math.create({ value: "x" }), schema.text("$y")]);
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, adjacent));
    pos = view.state.doc.content.size - 1;
    expect(view.someProp("handleTextInput", (handler) => handler(view, pos, pos, "$", () => view.state.tr))).toBe(true);
    expect(view.state.doc.firstChild?.childCount).toBe(2);
    expect(view.state.doc.firstChild?.child(1).attrs.value).toBe("y");
  });
});

it("shows the exact first-row selection and explains the two-row minimum", async () => {
  const ed = await mount("\n"); ed.action((ctx) => showTableDialog(ctx.get(editorViewCtx)));
  const first = document.querySelector<HTMLButtonElement>('.desk-table-grid [role="row"] button')!;
  first.dispatchEvent(new Event("pointerenter"));
  expect(document.querySelectorAll(".desk-table-grid button.selected")).toHaveLength(1);
  expect(document.querySelector(".desk-table-size")?.textContent).toBe("1 行 × 1 列（插入时至少 2 行）");
  first.click();
  ed.action((ctx) => expect(ctx.get(editorViewCtx).state.doc.firstChild?.childCount).toBe(2));
});

it("dismisses table picker on outside pointer, Escape, and explicit context close", async () => {
  const ed = await mount("\n");
  const open = () => ed.action((ctx) => showTableDialog(ctx.get(editorViewCtx)));
  open(); document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(document.querySelector(".desk-table-dialog")).toBeNull();
  open(); (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.querySelector(".desk-table-dialog")).toBeNull();
  open(); closeTableDialog();
  expect(document.querySelector(".desk-table-dialog")).toBeNull();
});
it("keeps existing dollar amounts as ordinary text on load", async () => {
  const ed = await mount("Cost $5 and $10 today.\n");
  ed.action((ctx) => {
    const doc = ctx.get(editorViewCtx).state.doc;
    expect(doc.firstChild?.textContent).toBe("Cost $5 and $10 today.");
    expect(doc.firstChild?.childCount).toBe(1);
  });
});

it("opens a newly inserted blank display formula and preserves it when explicitly closing", async () => {
  const ed = await mount("Start\n");
  insertMath(ed, true);
  const input = document.querySelector<HTMLTextAreaElement>(".desk-math-block .desk-math-input")!;
  expect(document.activeElement).toBe(input);
  input.value = "x^2"; input.dispatchEvent(new Event("input", { bubbles: true }));
  expect(docToMarkdown(ed)).toContain("x^2");
  flushMath(ed, { close: true });
  expect(input.hidden).toBe(true);
  expect(docToMarkdown(ed)).toContain("x^2");
});

it("round-trips ordinary dollar amounts without converting them to formulas", async () => {
  const ed = await mount("Cost $5 and $10 today.\n");
  const md = docToMarkdown(ed);
  expect(md).toContain("$5 and $10");
  expect(document.querySelector(".desk-math-inline")).toBeNull();
});
it("creates a selected-text inline formula and opens its source", async () => {
  const ed = await mount("alpha beta\n");
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 6)));
  });
  insertMath(ed, false);
  const input = document.querySelector<HTMLTextAreaElement>(".desk-math-inline .desk-math-input")!;
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("alpha");
  expect(docToMarkdown(ed)).toContain("$alpha$ beta");
});

it("keeps unsupported node selections unchanged when inserting math", async () => {
  const ed = await mount("![example](test.png)\n");
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 1)));
    const oldDoc = view.state.doc;
    const oldSelection = view.state.selection;
    insertMath(ed, false);
    expect(view.state.doc.eq(oldDoc)).toBe(true);
    expect(view.state.selection.eq(oldSelection)).toBe(true);
  });
});
it("reflects external undo in a still-open formula editor", async () => {
  const ed = await mount("$x$\n");
  editInline();
  const input = document.querySelector<HTMLTextAreaElement>(".desk-math-input")!;
  input.value = "xy"; input.dispatchEvent(new Event("input", { bubbles: true }));
  ed.action((ctx) => { const view = ctx.get(editorViewCtx); expect(undo(view.state, view.dispatch)).toBe(true); });
  expect(input.value).toBe("x");
  flushMath(ed);
  expect(docToMarkdown(ed)).toContain("$x$");
});
it("renders AI LaTeX brackets on load and after a source edit", async () => {
  const tex = String.raw`结果为 \(x_i^2 + \frac{1}{2}\)。
\[
\begin{aligned}
f(x) &= x^2 \\

g(x) &= \sqrt{x}
\end{aligned}
\]
结束。`;
  const ed = await mount(tex);
  const formulaValues = () => ed.action((ctx) => {
    const values: string[] = [];
    ctx.get(editorViewCtx).state.doc.descendants((node) => {
      if (node.type.name.endsWith("_math")) values.push(node.attrs.value);
    });
    return values;
  });
  expect(formulaValues()).toEqual([
    String.raw`x_i^2 + \frac{1}{2}`,
    String.raw`\begin{aligned}
f(x) &= x^2 \\

g(x) &= \sqrt{x}
\end{aligned}`,
  ]);
  expect(document.querySelectorAll(".desk-math .katex")).toHaveLength(2);
  expect(docToMarkdown(ed)).toContain(String.raw`$x_i^2 + \frac{1}{2}$`);
  markdownToDoc(ed, String.raw`\[\sqrt{2}\]`);
  expect(formulaValues()).toEqual([String.raw`\sqrt{2}`]);
  expect(document.querySelector(".desk-math-block .katex")).not.toBeNull();
});

it("respects code, escaped brackets, incomplete formulas and ordinary Markdown", async () => {
  const source = [
    String.raw`(ordinary) [label](https://example.org) \\(literal\\) \(unfinished`,
    "",
    "`" + String.raw`\(inline code\)` + "`",
    "",
    "```tex",
    String.raw`\[fenced code\]`,
    "```",
    "",
    String.raw`    \(indented code\)`,
    "",
    String.raw`\[`,
    "Unterminated display",
    "",
    "# Still a heading",
  ].join("\n");
  const ed = await mount(source);
  expect(document.querySelector(".desk-math")).toBeNull();
  const saved = docToMarkdown(ed);
  expect(saved).toContain(String.raw`\[fenced code\]`);
  expect(saved).toContain(String.raw`\(indented code\)`);
  expect(saved).toContain("# Still a heading");
  markdownToDoc(ed, saved);
  expect(document.querySelector(".desk-math")).toBeNull();
});

it("pastes AI Markdown as editable formula nodes", async () => {
  const ed = await mount("");
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const text = String.raw`行内 \(a+b\)

\[c=d\]`;
    const event = { clipboardData: { getData: (type: string) => type === "text/plain" ? text : "" } } as ClipboardEvent;
    expect(view.someProp("handlePaste", (handler) => handler(view, event, undefined as never))).toBe(true);
  });
  expect(document.querySelector(".desk-math-inline .katex")).not.toBeNull();
  expect(document.querySelector(".desk-math-block .katex")).not.toBeNull();
});

it("converts only parsed brackets in original Markdown for Pandoc", async () => {
  const source = [
    String.raw`结果 \(\frac{1}{2}\)，既有美元公式 $x$。`,
    String.raw`\[`,
    "x +",
    "",
    "y",
    String.raw`\]  `,
    "",
    "```tex",
    String.raw`\(code\)`,
    "```",
  ].join("\r\n");
  const ed = await mount(source);
  const exported = ed.action((ctx) => bracketMathForPandoc(source, ctx.get(remarkCtx).parse(source)));
  expect(exported).toBe([
    String.raw`结果 $\frac{1}{2}$，既有美元公式 $x$。`,
    "$$",
    "x +",
    "%",
    "y",
    "$$  ",
    "",
    "```tex",
    String.raw`\(code\)`,
    "```",
  ].join("\r\n"));
});

it("reads a display formula inside a blockquote without taking its prefixes into TeX", async () => {
  const ed = await mount([
    String.raw`> \[`,
    String.raw`> \sqrt{2}`,
    String.raw`> \]`,
    "Outside",
  ].join("\n"));
  ed.action((ctx) => {
    const quote = ctx.get(editorViewCtx).state.doc.firstChild!;
    expect(quote.type.name).toBe("blockquote");
    expect(quote.firstChild?.type.name).toBe("block_math");
    expect(quote.firstChild?.attrs.value).toBe(String.raw`\sqrt{2}`);
  });
});

it.each(["Backspace", "Delete"])("removes a cleared inline formula with %s and restores it on undo", async (key) => {
  const ed = await mount("Left $x+1$ right\n");
  editInline();
  const input = document.querySelector<HTMLTextAreaElement>(".desk-math-input")!;
  const nonempty = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  input.dispatchEvent(nonempty);
  expect(nonempty.defaultPrevented).toBe(false);
  input.value = "";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  const empty = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  input.dispatchEvent(empty);
  expect(empty.defaultPrevented).toBe(true);
  expect(document.querySelector(".desk-math")).toBeNull();
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    expect(view.state.doc.textContent).toBe("Left  right");
    expect(document.activeElement).toBe(view.dom);
    const coords = vi.spyOn(view, "coordsAtPos").mockReturnValue(new DOMRect());
    try { expect(undo(view.state, view.dispatch)).toBe(true); }
    finally { coords.mockRestore(); }
  });
  expect(docToMarkdown(ed)).toContain("$x+1$");
});

it("uses Delete to replace a cleared sole display formula with a writable document", async () => {
  const ed = await mount("$$\nx\n$$\n");
  document.querySelector<HTMLElement>(".desk-math > span")!.click();
  const input = document.querySelector<HTMLTextAreaElement>(".desk-math-input")!;
  input.value = "";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentForward", bubbles: true, cancelable: true }));
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    expect(view.state.doc.firstChild?.type.name).toBe("paragraph");
    expect(view.state.selection instanceof TextSelection).toBe(true);
    view.dispatch(view.state.tr.insertText("Continue"));
  });
  expect(docToMarkdown(ed).trim()).toBe("Continue");
});

it("keeps the delete formula button usable by keyboard and preserves other blocks", async () => {
  const ed = await mount("Before\n\n$$\nx^2\n$$\n\nAfter\n");
  document.querySelector<HTMLElement>(".desk-math > span")!.click();
  const remove = document.querySelector<HTMLButtonElement>(".desk-math-remove")!;
  remove.focus();
  expect(remove.hidden).toBe(false);
  remove.click();
  expect(document.querySelector(".desk-math")).toBeNull();
  expect(docToMarkdown(ed).trim()).toBe("Before\n\nAfter");
});

it("keeps an empty closed formula visibly available for editing or deleting", async () => {
  const ed = await mount("");
  insertMath(ed, true);
  flushMath(ed, { close: true });
  const placeholder = document.querySelector<HTMLElement>(".desk-math > [data-empty]")!;
  expect(placeholder.textContent).toBe("输入公式");
  placeholder.click();
  expect(document.activeElement).toBe(document.querySelector(".desk-math-input"));
});

it("pastes just the TeX when a complete display equation is copied into its input", async () => {
  const ed = await mount("");
  insertMath(ed, true);
  const input = document.querySelector<HTMLTextAreaElement>(".desk-math-input")!;
  const event = new Event("paste", { cancelable: true, bubbles: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: () => "$$\n\\frac{1}{2}\n$$" } });
  input.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(input.value).toBe("\\frac{1}{2}");
  expect(docToMarkdown(ed).trim()).toBe("$$\n\\frac{1}{2}\n$$");
});

it.each(["$$a\n+b$$", "$$\na\n+b$$", "$$a\n+b\n$$"])("ends a multiline %s display formula before ordinary prose", async (formula) => {
  const ed = await mount(`Before\n\n${formula}\n\nAfter\n`);
  ed.action((ctx) => {
    const doc = ctx.get(editorViewCtx).state.doc;
    expect(doc.childCount).toBe(3);
    expect(doc.child(1).type.name).toBe("block_math");
    expect(doc.child(1).attrs.value).toBe("a\n+b");
    expect(doc.lastChild?.textContent).toBe("After");
  });
});

it.each([
  ["值 mk", "inline_math", "$x_{2}$"],
  ["dm", "block_math", "$$\nx_{2}\n$$"],
])("opens a formula editor with the %s shortcut and saves its expanded value", async (markdown, type, expected) => {
  const ed = await mount(markdown);
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    expect(view.someProp("handleKeyDown", (run) => run(view, new KeyboardEvent("keydown", { key: "Tab" })))).toBe(true);
    let inserted = false;
    view.state.doc.descendants((node) => { if (node.type.name === type) inserted = true; });
    expect(inserted).toBe(true);
  });
  const input = document.querySelector<HTMLTextAreaElement>(".desk-math-input")!;
  expect(document.activeElement).toBe(input);
  input.value = "x2";
  input.setSelectionRange(2, 2);
  input.dispatchEvent(new InputEvent("input", { data: "2", inputType: "insertText", bubbles: true }));
  expect(docToMarkdown(ed)).toContain(expected);
});

it("renders Markdown superscript and subscript in the editor and PDF", async () => {
  const ed = await mount("PI<sup>2</sup>Net and x<sub>0</sub>");
  expect(document.querySelector("#write sup")?.textContent).toBe("2");
  expect(document.querySelector("#write sub")?.textContent).toBe("0");
  expect(docToMarkdown(ed)).toBe("PI<sup>2</sup>Net and x<sub>0</sub>\n");
  const html = await buildPrintHtml(docToHtml(ed), {
    title: "Scripts", theme: "academic", docPath: null, resolveImage: vi.fn(),
  });
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.querySelector("#write sup")?.textContent).toBe("2");
  expect(doc.querySelector("#write sub")?.textContent).toBe("0");
});

it("keeps unmatched script tags and code literal while preserving formatting inside paired tags", async () => {
  const ed = await mount("PI<sup>**2**</sup>Net and <sub>0, code `<sup>3</sup>`");
  expect(document.querySelector("#write sup strong, #write strong sup")?.textContent).toBe("2");
  expect(document.querySelector("#write sub")).toBeNull();
  expect(document.querySelector("#write code")?.textContent).toBe("<sup>3</sup>");
  expect(docToMarkdown(ed)).toContain("<sup>**2**</sup>");
});

it("turns a typed closing script tag into a semantic mark", async () => {
  const ed = await mount("");
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    view.dispatch(view.state.tr.insertText("PI<sup>2</sup", 1));
    const { head } = view.state.selection;
    expect(view.someProp("handleTextInput", (run) => run(view, head, head, ">", () => view.state.tr))).toBe(true);
  });
  expect(document.querySelector("#write sup")?.textContent).toBe("2");
  expect(docToMarkdown(ed)).toBe("PI<sup>2</sup>\n");
});

it("selects entire rows, extends by shift-click, and returns to a cell caret", async () => {
  const ed = await mount("\n");
  insertTable(ed, 4, 3);
  const { selectWholeRows, handleFullAxisShiftClick, escapeCellSelection } = await import("../src/editor/table-selection");
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const rows = Array.from(view.dom.querySelectorAll("tr"));
    const first = rows[1].querySelector("td,th")!;
    const third = rows[3].querySelector("td,th")!;
    const start = view.posAtDOM(first, 0);
    view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(start), 1)));
    expect(selectWholeRows(view)).toBe(true);
    expect(view.state.selection).toBeInstanceOf(CellSelection);
    expect((view.state.selection as CellSelection).isRowSelection()).toBe(true);
    let count = 0;
    (view.state.selection as CellSelection).forEachCell(() => count++);
    expect(count).toBe(3);
    const click = new MouseEvent("mousedown", { button: 0, shiftKey: true, cancelable: true });
    Object.defineProperty(click, "target", { value: third });
    expect(handleFullAxisShiftClick(view, click)).toBe(true);
    count = 0;
    (view.state.selection as CellSelection).forEachCell(() => count++);
    expect(count).toBe(9);
    const escape = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    expect(escapeCellSelection(view, escape)).toBe(true);
    expect(view.state.selection).toBeInstanceOf(TextSelection);
    expect(view.state.selection.empty).toBe(true);
  });
});

it("selects complete rows from a text range", async () => {
  const ed = await mount("\n");
  insertTable(ed, 4, 3);
  const { selectWholeRows } = await import("../src/editor/table-selection");
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const rows = Array.from(view.dom.querySelectorAll("tr"));
    const from = view.posAtDOM(rows[1].querySelector("td,th")!, 0);
    const to = view.posAtDOM(rows[3].querySelector("td,th")!, 0);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from + 1, to + 1)));
    expect(selectWholeRows(view)).toBe(true);
    let count = 0;
    (view.state.selection as CellSelection).forEachCell(() => count++);
    expect(count).toBe(9);
  });
});

it("navigates a table vertically and round trips a soft break", async () => {
  const ed = await mount("| A | B |\n| --- | --- |\n| first | second |\n");
  ed.action(ctx => {
    const view = ctx.get(editorViewCtx);
    let cell = 0;
    view.state.doc.descendants((node, pos) => { if (node.textContent === "second" && node.type.name === "table_cell") cell = pos; });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, cell + 2 + 3)));
    const key = (key: string, shiftKey = false) => view.someProp("handleKeyDown", handler => handler(view, new KeyboardEvent("keydown", { key, shiftKey })));
    expect(key("Enter", true)).toBe(true);
    const markdown = docToMarkdown(ed);
    expect(markdown).toContain("sec<br>ond");
    const before = view.state.doc;
    markdownToDoc(ed, markdown);
    expect(view.state.doc.toJSON()).toEqual(before.toJSON());
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, cell + 2)));
    expect(key("Enter")).toBe(true);
    const table = view.state.doc.firstChild!;
    expect(table.childCount).toBe(3);
    expect(view.state.selection.$head.index(-2)).toBe(1);
  });
});

it("expands a table when a TSV grid is pasted at its bottom-right cell", async () => {
  const ed = await mount("| A | B |\n| --- | --- |\n| x | y |\n");
  ed.action(ctx => {
    const view = ctx.get(editorViewCtx);
    let position = 0;
    view.state.doc.descendants((node, pos) => { if (node.isText && node.text === "y") position = pos; });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)));
    const event = { clipboardData: { getData: (type: string) => type === "text/plain" ? "中\t文\r\n英\t文" : "" }, preventDefault() {} } as ClipboardEvent;
    expect(view.someProp("handlePaste", handler => handler(view, event, view.state.selection.content()))).toBe(true);
    expect(view.state.doc.firstChild?.childCount).toBe(3);
    expect(view.state.doc.firstChild?.firstChild?.childCount).toBe(3);
    expect(view.state.doc.firstChild?.child(1).textContent).toBe("x中文");
  });
});

it("counts table headers, cell breaks and display formulas consistently in both modes", async () => {
  const markdown = [
    "| first | second | third |",
    "| --- | --- | --- |",
    "| foo<br>bar | two | three |",
    "",
    "$$",
    "x + y",
    "$$",
    "",
    "\\[",
    "z + w",
    "",
    "q",
    "\\]",
    "",
    "\\(a + b\\)",
  ].join("\n");
  const ed = await mount(markdown);
  ed.action(ctx => {
    const rich = richStatistics(ctx.get(editorViewCtx).state.doc, "");
    const source = markdownSourceStatistics(markdown, markdown, markdownLanguage.parser.parse(markdown));
    const stats = (input: typeof rich) => writingStats(input.text, input.paragraphs, input.lines, input.wordText);
    expect(stats(rich)).toMatchObject({ total: 17, lines: 7, paragraphs: 7 });
    expect(stats(source)).toMatchObject({ total: 17, lines: 7, paragraphs: 7 });
  });
});

it("serializes a standard hard break safely inside a table and keeps prose breaks", async () => {
  const ed = await mount("before  \nafter\n\n| A | B |\n| --- | --- |\n| foobar | y |\n");
  ed.action(ctx => {
    const view = ctx.get(editorViewCtx);
    let position = 0;
    view.state.doc.descendants((node, pos) => { if (node.text === "foobar") position = pos + 3; });
    view.dispatch(view.state.tr.insert(position, view.state.schema.nodes.hardbreak.create()));
  });
  const markdown = docToMarkdown(ed);
  expect(markdown).toContain("before  \nafter");
  expect(markdown).toContain("foo<br>bar");
  markdownToDoc(ed, markdown);
  expect(document.querySelector("td")?.innerHTML).toContain("foo<br>bar");
});

it.each(["字段\t说明", "\tconst a = 1;\n\tconst b = 2;"])("leaves non-grid TSV to normal paste in prose", async (text) => {
  const ed = await mount("正文");
  ed.action(ctx => {
    const view = ctx.get(editorViewCtx);
    const event = { clipboardData: { getData: (type: string) => type === "text/plain" ? text : "" }, preventDefault: vi.fn() } as unknown as ClipboardEvent;
    view.someProp("handlePaste", handler => handler(view, event, view.state.selection.content()));
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(view.dom.querySelector("table")).toBeNull();
  });
});

it("pastes the full grid over a smaller cell selection and blocks the table picker inside it", async () => {
  const ed = await mount("| A | B |\n| --- | --- |\n| x | y |\n");
  ed.action(ctx => {
    const view = ctx.get(editorViewCtx);
    const head = view.posAtDOM(view.dom.querySelector("th")!, 0) - 1;
    const tail = view.posAtDOM(view.dom.querySelectorAll("td")[1], 0) - 1;
    view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, head, tail)));
    const key = new KeyboardEvent("keydown", { key: "t", ctrlKey: true, cancelable: true });
    expect(view.someProp("handleKeyDown", handler => handler(view, key))).toBe(true);
    showTableDialog(view);
    expect(document.querySelector(".desk-table-dialog")).toBeNull();
    const event = {
      clipboardData: { getData: (type: string) => type === "text/plain" ? "1\t2\t3\n4\t5\t6\n7\t8\t9" : "" },
      preventDefault() {},
    } as ClipboardEvent;
    expect(view.someProp("handlePaste", handler => handler(view, event, view.state.selection.content()))).toBe(true);
    const table = view.state.doc.firstChild!;
    expect(table.childCount).toBe(3);
    expect(table.firstChild?.childCount).toBe(3);
    expect(table.child(2).child(2).textContent).toBe("9");
  });
});

it.each([
  "> \\\[\n> x + y\n> \\\]",
  "- \\\[\n  x + y\n  \\\]",
  "> $$\n> x + y\n> $$",
  "- $$\n  x + y\n  $$",
  "\\\[\nx + y\n\\\]",
])("counts display math paragraphs consistently in containers", async (formula) => {
  const markdown = formula + "\n\n正文 \\\(x\\\) 后续";
  const ed = await mount(markdown);
  ed.action(ctx => {
    const rich = richStatistics(ctx.get(editorViewCtx).state.doc, "");
    const source = markdownSourceStatistics(markdown, markdown, markdownLanguage.parser.parse(markdown));
    expect(source.paragraphs).toBe(rich.paragraphs);
    expect(source.paragraphs).toBe(1);
  });
});

it("keeps prose and code paragraphs alongside display math and Unicode", async () => {
  const markdown = [
    "😀 正文 \\(x\\) 内容",
    "",
    "> \\[",
    "> a + b",
    "> \\]",
    "",
    "- 后续文字",
    "",
    "```tex",
    "\\[",
    "example",
    "\\]",
    "```",
  ].join("\n");
  const ed = await mount(markdown);
  ed.action(ctx => {
    const rich = richStatistics(ctx.get(editorViewCtx).state.doc, "");
    const source = markdownSourceStatistics(markdown, markdown, markdownLanguage.parser.parse(markdown));
    expect(source.paragraphs).toBe(rich.paragraphs);
    expect(source.paragraphs).toBe(3);
  });
});

it("does not count quoted display math when the source tree is unavailable", () => {
  const source = "> \\[\n> x + y\n> \\]";
  expect(markdownSourceStatistics(source, source, null).paragraphs).toBe(0);
});
it.each([
  "- \\[\n- x\n- \\]",
  "> \\[\n\noutside\n\n> \\]",
  "```tex\n\\[\n```\n\n正文\n\n\\]",
])("preserves paragraphs outside an unfinished formula", async (markdown) => {
  const ed = await mount(markdown);
  ed.action(ctx => {
    const rich = richStatistics(ctx.get(editorViewCtx).state.doc, "");
    const source = markdownSourceStatistics(markdown, markdown, markdownLanguage.parser.parse(markdown));
    expect(source.paragraphs).toBe(rich.paragraphs);
  });
});