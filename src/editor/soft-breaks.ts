import { editorViewCtx, type Editor } from "@milkdown/kit/core";
import "./soft-breaks.css";

/** Change only presentation; the ProseMirror document and undo history stay intact. */
export function setSoftBreaks(editor: Editor, enabled: boolean): void {
  editor.action((ctx) => { ctx.get(editorViewCtx).dom.dataset.softBreaks = String(enabled); });
}
