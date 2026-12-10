import { afterEach, expect, it } from "vitest";
import { editorViewCtx } from "@milkdown/kit/core";
import { AllSelection } from "@milkdown/kit/prose/state";
import type { Editor } from "@milkdown/kit/core";
import { createEditor } from "../src/editor/milkdown";
import { docToMarkdown } from "../src/editor/serializer";
import { SourceMode } from "../src/editor/source-mode";

let editor: Editor | undefined;
let source: SourceMode | undefined;
afterEach(async () => { source?.destroy(); source = undefined; await editor?.destroy(); editor = undefined; document.body.replaceChildren(); });

it("keeps real blank lines between rich paragraphs in Markdown and copied text", async () => {
  const root = document.createElement("div"); document.body.append(root);
  editor = await createEditor({ root, initial: "Alpha\n\nBeta\n\nGamma\n" });
  expect(docToMarkdown(editor)).toContain("Alpha\n\nBeta\n\nGamma");
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
    const serialize = view.someProp("clipboardTextSerializer")!;
    expect(serialize(view.state.selection.content(), view)).toContain("Alpha\n\nBeta\n\nGamma");
  });
});

it("preserves pasted LF paragraph breaks while editing a CRLF source file", () => {
  const root = document.createElement("div"); document.body.append(root);
  source = new SourceMode(root, () => {});
  source.load("Existing\r\n", true);
  source.insert("Alpha\n\nBeta\n\n");
  expect(source.lineCount()).toBe(6);
  expect(source.read()).toBe("Alpha\r\n\r\nBeta\r\n\r\nExisting\r\n");
});

it("treats LF clipboard paste as separate lines in a CRLF document", () => {
  const root = document.createElement("div"); document.body.append(root);
  source = new SourceMode(root, () => {});
  source.load("Before\r\n", true);
  source.focus();
  const input = root.querySelector<HTMLElement>(".cm-content")!;
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: (type: string) => type === "text/plain" ? "First\n\nSecond\n\n" : "" } });
  input.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(source.read()).toBe("First\r\n\r\nSecond\r\n\r\nBefore\r\n");
  expect(source.lineCount()).toBe(6);
});

it.each(["\n", "\r\n"])("copies long source selection with %j line endings", (newline) => {
  const root = document.createElement("div"); document.body.append(root);
  source = new SourceMode(root, () => {});
  const text = Array.from({ length: 800 }, (_, index) => `Paragraph ${index}`).join(newline + newline) + newline;
  source.load(text, true);
  expect(source.read()).toBe(text);
  source.selectAll();
  let copied = "";
  const event = new Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { clearData() {}, setData: (_type: string, value: string) => { copied = value; } } });
  root.querySelector<HTMLElement>(".cm-content")!.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(copied).toBe(text);
});

it("preserves an explicit standalone HTML break on a Markdown round trip", async () => {
  const root = document.createElement("div"); document.body.append(root);
  editor = await createEditor({ root, initial: "Alpha\n\n<br />\n\nBeta\n" });
  expect(docToMarkdown(editor)).toBe("Alpha\n\n<br />\n\nBeta\n");
});

it("preserves an intentionally empty rich paragraph as a portable break", async () => {
  const root = document.createElement("div"); document.body.append(root);
  editor = await createEditor({ root, initial: "" });
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx), schema = view.state.schema;
    const a = schema.nodes.paragraph.create(null, schema.text("Alpha"));
    const empty = schema.nodes.paragraph.create();
    const b = schema.nodes.paragraph.create(null, schema.text("Beta"));
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, [a, empty, b]));
  });
  expect(docToMarkdown(editor)).toContain("Alpha\n\n<br />\n\nBeta");
});

it("keeps code-block blank lines, tight lists, and tables intact", async () => {
  const root = document.createElement("div"); document.body.append(root);
  const markdown = "- one\n- two\n\n```text\n<br />\n\ncode\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n";
  editor = await createEditor({ root, initial: markdown });
  const result = docToMarkdown(editor);
  expect(result).toContain("- one\n- two");
  expect(result).toContain("```text\n<br />\n\ncode\n```");
  expect(result).toContain("| A | B |\n| - | - |\n| 1 | 2 |");
});
