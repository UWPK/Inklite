// Pasting plain-text markdown.
//
// Found driving the app: pasting `**bold**` or `## Heading` from Notepad arrived
// as literal characters — the clipboard plugin was never loaded, so text/plain
// went straight in as text. These drive the editor's real paste handlers with a
// fake clipboard (jsdom has no ClipboardEvent data).
import { afterEach, describe, expect, it } from "vitest";
import { editorViewCtx } from "@milkdown/kit/core";
import type { Editor } from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";
import { pasteEditorText } from "../src/editor/math-paste";
import { createEditor } from "../src/editor/milkdown";
import { docToMarkdown, markdownToDoc } from "../src/editor/serializer";

let editor: Editor | null = null;

afterEach(async () => {
  await editor?.destroy();
  editor = null;
  document.body.replaceChildren();
});

async function mount(initial: string): Promise<Editor> {
  const root = document.createElement("div");
  document.body.appendChild(root);
  editor = await createEditor({ root, initial });
  return editor;
}

/** Run the editor's paste handlers the way ProseMirror does on a real paste. */
function paste(ed: Editor, data: Record<string, string>): boolean {
  return ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const event = {
      clipboardData: { getData: (type: string) => data[type] ?? "", items: [] },
      preventDefault() {},
    } as unknown as ClipboardEvent;
    return Boolean(view.someProp("handlePaste", (f) => f(view, event, undefined as never)));
  });
}

/** Caret on a fresh empty line at the end — where a paste usually lands.
 *  (Mid-paragraph, ProseMirror joins the first pasted block into the current
 *  one, as it does for any paste.) */
function caretOnNewLine(ed: Editor): void {
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const tr = view.state.tr.insert(view.state.doc.content.size, view.state.schema.nodes.paragraph.create());
    view.dispatch(tr.setSelection(TextSelection.atEnd(tr.doc)));
  });
}

it("lets users explicitly choose literal text or Markdown", async () => {
  const ed = await mount("");
  pasteEditorText(ed, "**文字**\n第二行", "plain");
  expect(document.querySelector("strong")).toBeNull();
  expect(document.querySelector("#write")?.textContent).toContain("**文字**");
  markdownToDoc(ed, "");
  pasteEditorText(ed, "**文字**", "markdown");
  expect(document.querySelector("strong")?.textContent).toBe("文字");
});

it("keeps repeated literal labels plain after saving a formatted copy next to them", async () => {
  const ed = await mount("");
  pasteEditorText(ed, "**标题：**正文", "markdown");
  pasteEditorText(ed, "**标题：**正文", "plain");
  markdownToDoc(ed, docToMarkdown(ed));
  expect(document.querySelectorAll("strong")).toHaveLength(1);
  expect(document.querySelector("#write")?.textContent).toContain("标题：正文**标题：**正文");
});

describe("pasting plain text", () => {
  it("parses markdown instead of inserting the syntax as text", async () => {
    const ed = await mount("Intro\n");
    caretOnNewLine(ed);
    expect(paste(ed, { "text/plain": "## Heading\n\n- **one**\n- two\n" })).toBe(true);
    const md = docToMarkdown(ed);
    expect(md).toContain("## Heading");
    expect(md).toContain("- **one**");
    expect(md).not.toContain("\\*\\*"); // escaped, i.e. literal, asterisks
  });

  it("pastes literally inside a code block", async () => {
    const ed = await mount("```\nx\n```\n");
    ed.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)));
    });
    // Declined by the markdown handler, so ProseMirror's default inserts text.
    expect(paste(ed, { "text/plain": "**not bold**" })).toBe(false);
  });
});

it("parses Chinese labels in Markdown wrapped by a browser and after saving", async () => {
  const text = "- **平台：**基于框架\n- **模型**：说明";
  const ed = await mount("");
  expect(paste(ed, { "text/plain": text, "text/html": '<meta charset="utf-8"><div class="copy" style="font-weight:400">' + text.replace("\n", "<br>") + "</div>" })).toBe(true);
  function check() {
    expect([...document.querySelectorAll("li strong")].map(el => el.textContent)).toEqual(["平台：", "模型"]);
  }
  check();
  markdownToDoc(ed, docToMarkdown(ed));
  check();
});

it("recovers escaped drive links and LaTeX copied from chat without parsing code", async () => {
  const source = [
    String.raw`\[file (line 3)](/C:/a_b/file.py:3) 和 [目录]\(/D:/a\_b/目录)`,
    String.raw`\\[ \\|x\\| + \frac{1}{2} \\]`,
    String.raw`值 \\(x_i\\)`,
    "`**标签：**文字` 和 `\\\\[ x \\\\]`",
    String.raw`\*\*原文：\*\*内容`,
  ].join("\n\n");
  const ed = await mount(source);
  function check() {
    expect([...document.querySelectorAll("a")].map(el => el.getAttribute("href"))).toEqual(["/C:/a_b/file.py:3", "/D:/a_b/目录"]);
    expect(document.querySelectorAll(".desk-math-block .katex")).toHaveLength(1);
    expect(document.querySelectorAll(".desk-math-inline .katex")).toHaveLength(1);
    expect(document.querySelectorAll("strong")).toHaveLength(0);
  }
  check();
  markdownToDoc(ed, docToMarkdown(ed));
  check();
});

it("retains bullets omitted by the browser when list labels contain literal Markdown", async () => {
  const ed = await mount("");
  expect(paste(ed, {
    "text/plain": "**甲：**内容\n**乙**：说明",
    "text/html": "<ul><li>**甲：**内容</li><li>**乙**：说明</li></ul>",
  })).toBe(true);
  expect([...document.querySelectorAll("li strong")].map(el => el.textContent)).toEqual(["甲：", "乙"]);
});
