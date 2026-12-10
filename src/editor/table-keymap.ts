import { TextSelection } from "@milkdown/kit/prose/state";
import { addRow, CellSelection, deleteCellSelection, deleteRow, moveTableColumn, moveTableRow, selectedRect, selectionCell, TableMap } from "@milkdown/kit/prose/tables";
import type { EditorView } from "@milkdown/kit/prose/view";

export function tableKeyDown(view: EditorView, event: KeyboardEvent): boolean {
  const { key, shiftKey, altKey } = event;
  if (!["Enter", "Tab", "Delete", "Backspace", "ArrowDown"].includes(key) && !(altKey && key.startsWith("Arrow"))) return false;
  const { state, dispatch } = view;
  const { selection, schema, doc } = state;
  const mod = event.ctrlKey || event.metaKey;
  const rect = selectedRect(state);
  const { table, tableStart, map } = rect;
  const head = selection instanceof CellSelection ? selection.$headCell : selectionCell(state);
  const { top: row, left: column } = map.findCell(head.pos - tableStart);
  const tableEnd = tableStart - 1 + table.nodeSize;
  const lastRow = row === map.height - 1;
  const exit = () => {
    const tr = state.tr.insert(tableEnd, schema.nodes.paragraph.create());
    dispatch(tr.setSelection(TextSelection.create(tr.doc, tableEnd + 1)).scrollIntoView());
    return true;
  };
  const jump = (r: number, c: number) => {
    const tr = state.tr;
    let offset = map.map[r * map.width + c];
    if (r === map.height) {
      addRow(tr, rect, r);
      offset = TableMap.get(tr.doc.nodeAt(tableStart - 1)!).map[r * map.width + c];
    }
    const start = tr.doc.resolve(tableStart + offset + 2);
    dispatch(tr.setSelection(TextSelection.create(tr.doc, start.end())).scrollIntoView());
    return true;
  };
  if (altKey && !mod && !shiftKey && key.startsWith("Arrow")) {
    if (!(selection instanceof TextSelection) || !selection.empty) return false;
    const rowMove = key === "ArrowUp" || key === "ArrowDown";
    const from = rowMove ? row : column;
    const to = from + (key === "ArrowUp" || key === "ArrowLeft" ? -1 : 1);
    if (Math.min(to, from) < (rowMove ? 1 : 0) || to >= (rowMove ? map.height : map.width)) return true;
    const move = rowMove ? moveTableRow : moveTableColumn;
    return move({ from, to, select: false, pos: selection.head })(state, (tr) => {
      const moved = tr.doc.nodeAt(tableStart - 1)!;
      const index = (rowMove ? to : row) * map.width + (rowMove ? column : to);
      const start = tableStart + TableMap.get(moved).map[index] + 2;
      dispatch(tr.setSelection(TextSelection.create(tr.doc, start + selection.$head.parentOffset)).scrollIntoView());
    });
  }
  if (altKey) return false;
  if (mod && shiftKey && key === "Backspace") {
    if (rect.top > 0 && rect.bottom - rect.top < map.height - 1) deleteRow(state, dispatch);
    return true;
  }
  if (!mod && !shiftKey && (key === "Backspace" || key === "Delete")) {
    if (selection instanceof CellSelection) return deleteCellSelection(state, dispatch);
    let emptyRow = true;
    head.parent.forEach(cell => { emptyRow &&= cell.firstChild?.content.size === 0; });
    if (key === "Backspace" && selection.empty && column === 0 && row > 0 && map.height > 2 &&
        selection.$head.parentOffset === 0 && emptyRow) return deleteRow(state, dispatch);
  }
  if (key === "Enter") {
    if (mod && !shiftKey && lastRow && tableEnd === doc.content.size) return exit();
    if (!mod && shiftKey && selection instanceof TextSelection) {
      dispatch(state.tr.replaceSelectionWith(schema.nodes.table_break.create()).scrollIntoView());
      return true;
    }
    if (mod || shiftKey) return false;
    return jump(row + 1, column);
  }
  if (!mod && key === "Tab") {
    const index = row * map.width + column + (shiftKey ? -1 : 1);
    return index >= 0 && jump(Math.floor(index / map.width), index % map.width);
  }
  if (!mod && !shiftKey && key === "ArrowDown" && selection.empty && lastRow &&
      tableEnd === doc.content.size && view.endOfTextblock("down")) return exit();
  return false;
}
