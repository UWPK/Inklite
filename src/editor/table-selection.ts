import { TextSelection } from "@milkdown/kit/prose/state";
import { CellSelection } from "@milkdown/kit/prose/tables";
import type { ResolvedPos } from "@milkdown/kit/prose/model";
import type { EditorView } from "@milkdown/kit/prose/view";

const selectionAxes = new WeakMap<CellSelection, "row" | "column">();
export function selectTableAxis(view: EditorView, axis: "row" | "column", anchor: ResolvedPos, head: ResolvedPos) {
  const selection = axis === "row" ? CellSelection.rowSelection(anchor, head) : CellSelection.colSelection(anchor, head);
  selectionAxes.set(selection, axis);
  view.dispatch(view.state.tr.setSelection(selection));
}

function containingCell(position: ResolvedPos): ResolvedPos | null {
  for (let depth = position.depth; depth > 0; depth--) {
    const role = position.node(depth).type.spec.tableRole;
    if (role === "cell" || role === "header_cell") return position.doc.resolve(position.before(depth));
  }
  return null;
}

export function selectWholeRows(view: EditorView): boolean {
  const selection = view.state.selection;
  const anchor = selection instanceof CellSelection ? selection.$anchorCell : containingCell(selection.$anchor);
  const head = selection instanceof CellSelection ? selection.$headCell : containingCell(selection.$head);
  if (!anchor || !head || anchor.start(-1) !== head.start(-1)) return false;
  selectTableAxis(view, "row", anchor, head);
  return true;
}

export function handleFullAxisShiftClick(view: EditorView, event: MouseEvent): boolean {
  const selection = view.state.selection;
  if (view.composing || event.button !== 0 || !event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
      !(selection instanceof CellSelection) || (!selection.isRowSelection() && !selection.isColSelection())) return false;
  const element = event.target instanceof Element ? event.target.closest("td, th") : null;
  if (!element || !view.dom.contains(element)) return false;
  const target = containingCell(view.state.doc.resolve(view.posAtDOM(element, 0)));
  if (!target || target.start(-1) !== selection.$anchorCell.start(-1)) return false;
  const axis = selectionAxes.get(selection) ?? (selection.isRowSelection() ? "row" : "column");
  selectTableAxis(view, axis, selection.$anchorCell, target);
  event.preventDefault();
  return true;
}

export function escapeCellSelection(view: EditorView, event: KeyboardEvent): boolean {
  const selection = view.state.selection;
  if (event.key !== "Escape" || view.composing || event.isComposing || !(selection instanceof CellSelection)) return false;
  view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(selection.$headCell.pos + 1), 1)));
  event.preventDefault();
  return true;
}
