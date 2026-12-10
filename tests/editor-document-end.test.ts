import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { editorViewCtx, type Editor } from "@milkdown/kit/core";
import { GapCursor } from "@milkdown/kit/prose/gapcursor";
import { TextSelection } from "@milkdown/kit/prose/state";
import { createEditor } from "../src/editor/milkdown";
import { markdownToDoc } from "../src/editor/serializer";

let editor: Editor | undefined;
let root: HTMLElement;
beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
});
afterEach(async () => {
  await editor?.destroy();
  editor = undefined;
  root.remove();
});

it.each([
  "```text\nexample\n```",
  "| H |\n| - |\n| A |",
  "$$\nx^2\n$$",
  "- First\n- Last",
])("keeps the document unchanged when focusing below a final block before typing", async (markdown) => {
  const onChange = vi.fn();
  const ed = editor = await createEditor({ root, onChange });
  markdownToDoc(ed, markdown);
  onChange.mockClear();
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const { doc } = view.state;
    const tail = view.nodeDOM(doc.content.size - doc.lastChild!.nodeSize) as HTMLElement;
    vi.spyOn(tail, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 50, 30));
    vi.spyOn(view, "coordsAtPos").mockReturnValue(new DOMRect());
    view.dom.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientY: 100 }));
    expect(view.state.doc).toBe(doc);
    expect(view.state.selection).toBeInstanceOf(GapCursor);
    expect(onChange).not.toHaveBeenCalled();
    const write = new InputEvent("beforeinput", { inputType: "insertText", data: "New text", bubbles: true, cancelable: true });
    view.dom.dispatchEvent(write);
    expect(write.defaultPrevented).toBe(true);
    expect(view.state.doc.childCount).toBe(doc.childCount + 1);
    expect(view.state.doc.lastChild?.type.name).toBe("paragraph");
    expect(view.state.doc.lastChild?.textContent).toBe("New text");
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

it("moves down from a trailing code block without adding a blank paragraph", async () => {
  const onChange = vi.fn();
  const ed = editor = await createEditor({ root, initial: "```text\nexample\n```", onChange });
  onChange.mockClear();
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const { doc } = view.state;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, doc.content.size - 1)));
    vi.spyOn(view, "endOfTextblock").mockReturnValue(true);
    vi.spyOn(view, "coordsAtPos").mockReturnValue(new DOMRect());
    const arrow = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true });
    view.dom.dispatchEvent(arrow);
    expect(arrow.defaultPrevented).toBe(true);
    expect(view.state.selection).toBeInstanceOf(GapCursor);
    expect(view.state.doc).toBe(doc);
    expect(onChange).not.toHaveBeenCalled();
  });
});

it("leaves source-mode clicks alone", async () => {
  const onChange = vi.fn();
  const ed = editor = await createEditor({ root, initial: "$$\nx\n$$", onChange });
  document.body.classList.add("desk-source");
  try {
    const source = document.createElement("div");
    root.append(source);
    onChange.mockClear();
    const click = new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientY: 100 });
    ed.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const { doc } = view.state;
      source.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(false);
      expect(view.state.doc).toBe(doc);
    });
    expect(onChange).not.toHaveBeenCalled();
  } finally {
    document.body.classList.remove("desk-source");
  }
});
