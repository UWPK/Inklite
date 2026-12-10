import { afterEach, expect, it, vi } from "vitest";
import { editorViewCtx, type Editor } from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";
import { undo } from "@milkdown/kit/prose/history";
import { createEditor } from "../src/editor/milkdown";
import { setSoftBreaks } from "../src/editor/soft-breaks";
import { docToMarkdown } from "../src/editor/serializer";

let editor: Editor | undefined;
afterEach(async () => { await editor?.destroy(); editor = undefined; document.body.replaceChildren(); });
async function mount(initial: string, onChange?: () => void) {
  const root = document.createElement("div"); document.body.append(root);
  return editor = await createEditor({ root, initial, onChange });
}

it("keeps soft newline text intact when toggling presentation and editing", async () => {
  const changed = vi.fn();
  const ed = await mount("First line\nsecond line\n", changed);
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const doc = view.state.doc;
    expect(doc.firstChild?.textContent).toBe("First line\nsecond line");
    expect(view.dom.dataset.softBreaks).toBe("false");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 5)));
    const selection = view.state.selection;
    setSoftBreaks(ed, true);
    expect(view.dom.dataset.softBreaks).toBe("true");
    expect(view.state.doc).toBe(doc);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(changed).not.toHaveBeenCalled();
    setSoftBreaks(ed, false);
    view.dispatch(view.state.tr.insertText("X", 1));
  });
  expect(docToMarkdown(ed)).toBe("XFirst line\nsecond line\n");
  setSoftBreaks(ed, true);
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    expect(undo(view.state, view.dispatch)).toBe(true);
  });
  expect(docToMarkdown(ed)).toBe("First line\nsecond line\n");
});

it.each(["first  \nsecond\n", "first\\\nsecond\n"])("keeps a hard break distinct for %j", async (text) => {
  const ed = await mount(text);
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const paragraph = view.state.doc.firstChild!;
    expect(paragraph.child(1).type.name).toBe("hardbreak");
    setSoftBreaks(ed, true);
    expect(paragraph.child(1).type.name).toBe("hardbreak");
    setSoftBreaks(ed, false);
  });
  expect(docToMarkdown(ed)).toBe("first  \nsecond\n");
});

it("leaves fenced code content and markdown paragraph boundaries unchanged", async () => {
  const text = "Alpha\nbeta\n\n```text\nOne\nTwo\n```\n\nLast\nline\n";
  const ed = await mount(text);
  const before = docToMarkdown(ed);
  setSoftBreaks(ed, true); expect(docToMarkdown(ed)).toBe(before);
  setSoftBreaks(ed, false); expect(docToMarkdown(ed)).toBe(before);
  expect(before).toContain("```text\nOne\nTwo\n```");
  expect(before).toContain("Alpha\nbeta\n\n");
});

it("keeps existing soft-break nodes distinct through edits, toggles and undo", async () => {
  const ed = await mount("A  B\nC\n\n- list\n  continuation\n\n```txt\ncode\nnext\n```\n");
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const soft = 'span[data-type="hardbreak"][data-is-inline="true"]';
    expect(view.dom.querySelectorAll(soft)).toHaveLength(2);
    expect(view.dom.querySelector(`pre ${soft}`)).toBeNull();
    expect(view.state.doc.firstChild?.textContent).toBe("A  B\nC");
    view.dispatch(view.state.tr.insertText("X", 2));
    expect(view.dom.querySelectorAll(soft)).toHaveLength(2);
    setSoftBreaks(ed, true);
    expect(view.dom.querySelectorAll(soft)).toHaveLength(2);
    expect(undo(view.state, view.dispatch)).toBe(true);
    setSoftBreaks(ed, false);
    expect(view.state.doc.firstChild?.textContent).toBe("A  B\nC");
  });
  expect(docToMarkdown(ed)).toContain("A  B\nC");
});
it("renders a true hard break as a br node", async () => {
  const ed = await mount("first  \nsecond\n");
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    expect(view.dom.querySelector('span[data-type="hardbreak"][data-is-inline="true"]')).toBeNull();
    expect(view.dom.querySelector("br")).not.toBeNull();
  });
});
