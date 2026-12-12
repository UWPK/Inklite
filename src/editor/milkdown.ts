import type { MilkdownPlugin } from "@milkdown/kit/ctx";
// Milkdown WYSIWYG editor, with tables, math and document-change notifications.
import { Editor, defaultValueCtx, editorViewCtx, rootCtx } from "@milkdown/kit/core";
import { commonmark } from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import { clipboard } from "@milkdown/kit/plugin/clipboard";
import { history } from "@milkdown/kit/plugin/history";
import { $prose } from "@milkdown/kit/utils";
import { GapCursor, gapCursor } from "@milkdown/kit/prose/gapcursor";
import "@milkdown/kit/prose/gapcursor/style/gapcursor.css";
import { EditorState, Plugin, PluginKey, TextSelection, type Selection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { emoji } from "./emoji";
import { markdownCompat } from "./markdown-compat";
import { math } from "./math";
import { displayDollarMath, mathPaste } from "./math-paste";
import { tableBreaks, tableColumnResize, tableInteractions } from "./table";
import { taskCheckboxes } from "./tasks";
import { codeBlocks } from "./code-block";
import { searchPlugin } from "../ui/search";
import { useCanonical } from "./canonical";
import { htmlConstructs } from "./html-constructs";
import { setSoftBreaks } from "./soft-breaks";

function documentChanges(onChange: () => void) {
  return $prose(() => new Plugin({
    state: {
      init: () => null,
      apply(tr) {
        if (tr.docChanged) onChange();
        return null;
      },
    },
  }));
}
/** Position the caret at the end without inserting a paragraph on navigation. */
function caretToEnd(view: EditorView, reveal = true): void {
  const { doc, tr } = view.state;
  const tail = doc.lastChild?.type.name;
  const selection = tail === "paragraph" || tail === "heading"
    ? TextSelection.atEnd(doc)
    : new GapCursor(doc.resolve(doc.content.size));
  const update = tr.setSelection(selection);
  view.dispatch(reveal ? update.scrollIntoView() : update);
  view.focus();
}

function reachTheEndPlugin(root: HTMLElement) {
  return $prose(() => new Plugin({
    key: new PluginKey("toril-reach-the-end"),
    props: {
      handleKeyDown(view, event) {
        const { selection, doc } = view.state;
        if (event.key !== "ArrowDown" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
        if (!selection.empty || !selection.$head.depth || !view.endOfTextblock("down")) return false;
        if (doc.lastChild?.type.name === "paragraph" || doc.lastChild?.type.name === "heading") return false;
        // A later text block can use ordinary navigation.
        let later = false;
        doc.nodesBetween(selection.$head.after(), doc.content.size, (node) => {
          if (node.isTextblock) later = true;
          return !later;
        });
        if (later) return false;
        caretToEnd(view);
        return true;
      },
      handleDOMEvents: {
        beforeinput(view, event) {
          if (!(view.state.selection instanceof GapCursor) || event.inputType !== "insertText" || event.isComposing || !event.data) return false;
          event.preventDefault();
          view.dispatch(view.state.tr.replaceSelectionWith(view.state.schema.text(event.data)).scrollIntoView());
          return true;
        },
      },
    },
    view(view) {
      const onMouseDown = (event: MouseEvent) => {
        if (event.button !== 0 || view.dom.closest(".desk-source")) return;
        if (view.dom.contains(event.target as Node)) {
          if (event.target !== view.dom) return;
          const { doc } = view.state;
          const tail = doc.lastChild && view.nodeDOM(doc.content.size - doc.lastChild.nodeSize);
          if (!(tail instanceof HTMLElement) || event.clientY <= tail.getBoundingClientRect().bottom) return;
          event.preventDefault();
          caretToEnd(view, false);
          return;
        }
        const box = root.getBoundingClientRect();
        // Leave the scrollbars to the browser.
        if (event.clientX >= box.left + root.clientLeft + root.clientWidth) return;
        if (event.clientY >= box.top + root.clientTop + root.clientHeight) return;
        const content = view.dom.getBoundingClientRect();
        if (event.clientY < content.top) return;
        event.preventDefault();
        if (event.clientY > content.bottom) {
          caretToEnd(view, false);
          return;
        }
        // Beside the text: use the nearest line in the writing surface.
        const left = Math.min(Math.max(event.clientX, content.left + 1), content.right - 1);
        const hit = view.posAtCoords({ left, top: event.clientY });
        if (hit) view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(hit.pos))));
        view.focus();
      };
      root.addEventListener("mousedown", onMouseDown, true);
      return { destroy: () => root.removeEventListener("mousedown", onMouseDown, true) };
    },
  }));
}

/**
 * Start the editor's state over on the document it already holds: empty undo
 * history. Called after every programmatic load, because the tabs share one
 * editor — without it, the first Ctrl+Z after switching tabs would "undo" the
 * switch and put the previous tab's text into this one.
 *
 * `caret: "start"` is for showing a different document. For a reload of the
 * same one (an external change merged in), pass the {@link caretOf} taken
 * *before* the load: a whole-document replace maps every position to the end,
 * so someone typing in the first line when a merge landed found their next
 * keystrokes at the bottom of the note. The old offsets, clamped, are right
 * whenever the change was below the caret and close otherwise.
 */
export function resetHistory(editor: Editor, caret: "start" | CaretSnapshot = "start"): void {
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const { doc, plugins } = view.state;
    let selection: Selection | undefined;
    if (caret !== "start") {
      const clamp = (pos: number) => Math.max(0, Math.min(pos, doc.content.size));
      selection = TextSelection.between(doc.resolve(clamp(caret.anchor)), doc.resolve(clamp(caret.head)));
    }
    view.updateState(EditorState.create({ doc, plugins, selection }));
  });
}

/** Where the caret is, as plain offsets that survive a document swap. */
export interface CaretSnapshot {
  anchor: number;
  head: number;
}

export function caretOf(editor: Editor): CaretSnapshot {
  return editor.action((ctx) => {
    const { anchor, head } = ctx.get(editorViewCtx).state.selection;
    return { anchor, head };
  });
}

export interface CreateEditorOptions {
  /** Element the editor mounts into. */
  root: HTMLElement;
  /** Initial markdown to load. */
  initial?: string;
  /** Called whenever the document changes (user edits or programmatic loads). */
  onChange?: () => void;
  extensions?: MilkdownPlugin[];
}

/** Create and mount a Milkdown editor. Resolves once it is ready. */
export function createEditor(options: CreateEditorOptions): Promise<Editor> {
  const { root, initial = "", onChange } = options;
  let editor = useCanonical(
    Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, root);
        ctx.set(defaultValueCtx, initial);

      })
      .use(tableBreaks)
      .use(commonmark)
      .use(tableInteractions)
      .use(tableColumnResize)
      .use(gfm)
      .use(taskCheckboxes)
      .use(codeBlocks)
      .use(math)
      .use(displayDollarMath)
      .use(markdownCompat)
      .use(mathPaste)
      .use(emoji)
      .use(htmlConstructs)
      .use(history)
      .use(searchPlugin())
      .use(reachTheEndPlugin(root))
      .use($prose(() => gapCursor())),
  );
  if (onChange) editor = editor.use(documentChanges(onChange));
  if (options.extensions) editor = editor.use(options.extensions);
  // Paste handlers run in registration order, so this must come after the
  // image handler: a copied image often carries an HTML twin that the clipboard
  // plugin would otherwise take first.
  //
  // Pasting markdown as plain text used to arrive literally — `**bold**`,
  // `## Heading` — in a markdown editor. This parses text/plain through the same
  // parser that opens files (§3.2), leaves HTML pastes on ProseMirror's
  // schema-limited path, and pastes literally inside a code block. It also
  // makes a copy *out* of Toril put markdown, not bare text, on the clipboard.
  editor = editor.use(clipboard);
  return editor.create().then((created) => {
    created.action((ctx) => { ctx.get(editorViewCtx).dom.id = "write"; });
    setSoftBreaks(created, false);
    return created;
  });
}
