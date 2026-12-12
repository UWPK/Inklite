import { openContextMenu, type MenuEntry } from "../ui/contextmenu";

export interface EditorContextMenuOptions {
  state(): { selected: boolean; compact: boolean };
  run(id: string): void;
}

/** Install the in-app context menu only on the two editable document surfaces. */
export function installEditorContextMenu(root: HTMLElement, options: EditorContextMenuOptions): void {
  const editorFor = (target: EventTarget | null): HTMLElement | null => {
    const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
    if (!element || !root.contains(element)) return null;
    const editor = element.closest<HTMLElement>(".ProseMirror, #write, .cm-content");
    if (!editor || !root.contains(editor)) return null;
    // Formula fields, code controls and other embedded inputs keep their own menus.
    const control = element.closest("input, textarea, select, button, [contenteditable='false']");
    if (control && editor.contains(control)) return null;
    return editor;
  };

  const keyboardPoint = (editor: HTMLElement): { x: number; y: number } => {
    const selection = window.getSelection();
    if (selection?.rangeCount && selection.anchorNode && editor.contains(selection.anchorNode)) {
      const range = selection.getRangeAt(0);
      if (typeof range.getBoundingClientRect === "function") {
        const rect = range.getBoundingClientRect();
        if (rect.width || rect.height) return { x: rect.left, y: rect.bottom };
      }
    }
    const rect = editor.getBoundingClientRect();
    return { x: rect.left, y: rect.top };
  };

  const show = (editor: HTMLElement, x: number, y: number) => {
    const { selected, compact } = options.state();
    if (!editor.contains(document.activeElement)) editor.focus({ preventScroll: true });
    const item = (id: string, label: string, disabled = false): MenuEntry => ({
      label, disabled, onSelect: () => options.run(id),
    });
    const entries: MenuEntry[] = [
      item("menu_cut", "剪切", !selected),
      item("menu_copy", "复制", !selected),
      ...(compact ? [item("menu_copy_markdown", "紧凑复制", !selected)] : []),
      item("menu_paste", "智能粘贴"),
      item("menu_paste_markdown", "粘贴为 Markdown"),
      item("menu_paste_plain", "粘贴为纯文本"),
      "separator",
      item("menu_select_all", "全选"),
    ];
    openContextMenu({ x, y, entries });
  };

  root.addEventListener("mousedown", (event) => {
    if (event.button === 2 && editorFor(event.target) && options.state().selected) event.preventDefault();
  }, true);

  root.addEventListener("contextmenu", (event) => {
    const editor = editorFor(event.target);
    if (!editor) return;
    event.preventDefault();
    event.stopPropagation();
    const point = event.clientX === 0 && event.clientY === 0 ? keyboardPoint(editor) : { x: event.clientX, y: event.clientY };
    show(editor, point.x, point.y);
  });

  root.addEventListener("keydown", (event) => {
    if (event.isComposing || !(event.key === "ContextMenu" || event.key === "F10" && event.shiftKey)) return;
    const editor = editorFor(event.target);
    if (!editor) return;
    event.preventDefault();
    event.stopPropagation();
    const point = keyboardPoint(editor);
    show(editor, point.x, point.y);
  });
}
