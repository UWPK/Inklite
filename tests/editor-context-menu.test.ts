import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installEditorContextMenu } from "../src/editor/editor-context-menu";
import { closeContextMenu } from "../src/ui/contextmenu";
import { SourceMode } from "../src/editor/source-mode";
import type { EditorView as CodeView } from "@codemirror/view";
import { createEditor } from "../src/editor/milkdown";
import { editorViewCtx } from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";

let root: HTMLElement;
let rich: HTMLElement;
let source: HTMLElement;
let run: ReturnType<typeof vi.fn>;
let state: { selected: boolean; compact: boolean };

beforeEach(() => {
  root = document.createElement("main"); root.id = "editor";
  root.innerHTML = '<div id="write" class="ProseMirror" contenteditable="true"><p>Alpha Beta</p><span contenteditable="false"><textarea>formula</textarea></span></div><div class="cm-content" contenteditable="true"><div class="cm-line"># Alpha</div></div><button id="other">Other</button>';
  document.body.append(root);
  rich = root.querySelector("#write")!;
  source = root.querySelector(".cm-content")!;
  run = vi.fn(); state = { selected: true, compact: true };
  installEditorContextMenu(root, { state: () => state, run });
});
afterEach(() => { closeContextMenu(); document.getSelection()?.removeAllRanges(); document.body.replaceChildren(); });

function context(target: Element, x = 40, y = 50): MouseEvent {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 });
  target.dispatchEvent(event); return event;
}
function items(): HTMLButtonElement[] { return [...document.querySelectorAll<HTMLButtonElement>(".context-menu-item")]; }

describe("editor context menu", () => {
  it("shows selected Markdown source actions and restores source focus before dispatch", () => {
    source.focus();
    const selectedText = source.querySelector(".cm-line")!.firstChild!;
    const range = document.createRange(); range.setStart(selectedText, 2); range.setEnd(selectedText, 7);
    document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range);
    const before = source.textContent;
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 2 });
    selectedText.parentElement!.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    const event = context(selectedText.parentElement!);
    expect(event.defaultPrevented).toBe(true);
    expect(items().map((item) => item.textContent)).toEqual(["剪切", "复制", "紧凑复制", "智能粘贴", "粘贴为 Markdown", "粘贴为纯文本", "全选"]);
    expect(source.textContent).toBe(before);
    let focusDuringAction: Element | null = null;
    run.mockImplementation(() => { focusDuringAction = document.activeElement; });
    items()[2].click();
    expect(run).toHaveBeenCalledWith("menu_copy_markdown");
    expect(focusDuringAction).toBe(source);
    expect(source.textContent).toBe(before);
  });

  it("disables selection-dependent rows for an empty selection", () => {
    state = { selected: false, compact: true };
    rich.focus(); context(rich.querySelector("p")!);
    expect(items().map((item) => item.disabled)).toEqual([true, true, true, false, false, false, false]);
    items()[0].click(); items()[1].click(); items()[2].click();
    expect(run).not.toHaveBeenCalled();
    items()[3].click(); expect(run).toHaveBeenCalledWith("menu_paste");
  });

  it("omits compact copy when the controller reports it unsupported", () => {
    state = { selected: true, compact: false };
    rich.focus(); context(rich.querySelector("p")!);
    expect(items().map((item) => item.textContent)).toEqual(["剪切", "复制", "智能粘贴", "粘贴为 Markdown", "粘贴为纯文本", "全选"]);
    items()[5].click(); expect(run).toHaveBeenCalledWith("menu_select_all");
  });

  it("supports Shift+F10, context-menu key and Escape with focus restoration", () => {
    source.focus();
    const event = new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true });
    source.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(items()).toHaveLength(7);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector(".context-menu")).toBeNull();
    expect(document.activeElement).toBe(source);
    source.dispatchEvent(new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true, cancelable: true }));
    expect(items()).toHaveLength(7);
  });

  it("focuses an unfocused editor before opening its menu", () => {
    (root.querySelector("#other") as HTMLElement).focus();
    context(source.querySelector(".cm-line")!);
    let focusDuringAction: Element | null = null;
    run.mockImplementation(() => { focusDuringAction = document.activeElement; });
    items()[1].click();
    expect(focusDuringAction).toBe(source);
  });

  it("leaves unrelated controls and embedded editable fields to the browser", () => {
    for (const target of [root.querySelector("#other")!, root.querySelector("textarea")!]) {
      const event = context(target);
      expect(event.defaultPrevented).toBe(false);
      expect(document.querySelector(".context-menu")).toBeNull();
    }
  });
});

it("preserves a virtualized CodeMirror selection while opening and invoking the menu", () => {
  root.replaceChildren();
  const mode = new SourceMode(root, () => {});
  const text = Array.from({ length: 500 }, (_, i) => `Line ${i}`).join("\n\n");
  mode.load(text, true); mode.selectAll();
  const view = (mode as unknown as { view: CodeView }).view;
  const before = view.state.selection;
  context(view.contentDOM);
  expect(view.state.selection.eq(before)).toBe(true);
  items()[2].click();
  expect(view.state.selection.eq(before)).toBe(true);
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(text);
  mode.destroy();
});

it("preserves the real ProseMirror selection and document while opening a menu", async () => {
  root.replaceChildren();
  const editor = await createEditor({ root, initial: "Alpha Beta\n\nSecond paragraph\n" });
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2, 12)));
    view.focus();
    const selection = view.state.selection, doc = view.state.doc;
    context(view.dom.querySelector("p")!);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(view.state.doc).toBe(doc);
    items()[2].click();
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(view.state.doc).toBe(doc);
  });
  await editor.destroy();
});