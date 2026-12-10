import { TextSelection } from "@milkdown/kit/prose/state";
import { addColumn, addRow, cellAround, CellSelection, deleteCellSelection, deleteColumn, deleteRow, deleteTable, columnResizingPluginKey, moveTableColumn, moveTableRow, selectedRect, TableMap } from "@milkdown/kit/prose/tables";
import type { EditorView } from "@milkdown/kit/prose/view";
import { selectTableAxis } from "./table-selection";

type Axis = "row" | "column";

export function tableHandles(view: EditorView, align: (value: "left" | "center" | "right") => void, closeDialog: () => void, copyMarkdown: (table: ReturnType<typeof selectedRect>["table"]) => string) {
  const editor = view.dom.closest("#editor") ?? view.dom;
  const controls = document.createElement("div");
  controls.className = "desk-table-handles";
  const menu = document.createElement("div");
  menu.className = "desk-table-toolbar";
  menu.setAttribute("role", "toolbar");
  menu.hidden = true;
  let active: Axis | "table" | null = null;
  let hovered: HTMLTableCellElement | null = null;
  let drag: { grip: HTMLButtonElement; axis: Axis; id: number; from: number; to: number; x: number; y: number; moved: boolean; table: HTMLTableElement } | null = null;
  let frame = 0;
  let suppressClick = false;
  const button = (parent: HTMLElement, label: string, text: string, run: (event: MouseEvent) => void) => {
    const el = document.createElement("button");
    el.type = "button";
    el.title = label;
    el.setAttribute("aria-label", label);
    el.textContent = text;
    el.addEventListener("mousedown", event => event.preventDefault());
    el.addEventListener("click", run);
    parent.append(el);
    return el;
  };
  const position = (el: HTMLElement, x: number, y: number) => {
    el.style.left = `${Math.round(x)}px`;
    el.style.top = `${Math.round(y)}px`;
  };
  const resolve = (cell: HTMLTableCellElement) => cellAround(view.state.doc.resolve(view.posAtDOM(cell, 0)));
  const rectAtHover = () => {
    const cell = hovered && view.dom.contains(hovered) ? resolve(hovered) : null;
    if (!cell) return null;
    const table = cell.node(-1), tableStart = cell.start(-1), map = TableMap.get(table);
    return { table, tableStart, map, ...map.findCell(cell.pos - tableStart) };
  };
  const select = (axis: NonNullable<typeof active>, shift: boolean) => {
    const cell = hovered && resolve(hovered);
    if (!cell) return;
    const previous = view.state.selection;
    const anchor = shift && active === axis && previous instanceof CellSelection && previous.$anchorCell.start(-1) === cell.start(-1)
      ? previous.$anchorCell : cell;
    active = axis;
    if (axis === "table") {
      const { map, tableStart } = rectAtHover()!;
      view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, tableStart + map.map[0], tableStart + map.map[map.map.length - 1])));
    } else {
      selectTableAxis(view, axis, anchor, cell);
    }
    view.focus();
    refresh();
  };
  const row = button(controls, "选中行，拖动可排序", "", event => select("row", event.shiftKey));
  const col = button(controls, "选中列，拖动可排序", "", event => select("column", event.shiftKey));
  const all = button(controls, "选中表格", "▦", event => select("table", event.shiftKey));
  const insert = (axis: Axis, edge: boolean, count = 1) => {
    const rect = rectAtHover();
    if (!rect) return;
    const index = axis === "row" ? edge ? rect.map.height : rect.bottom : edge ? rect.map.width : rect.right;
    const tr = view.state.tr;
    let current = rect;
    for (let i = 0; i < count; i++) {
      if (axis === "row") addRow(tr, current, index + i);
      else addColumn(tr, current, index + i);
      const table = tr.doc.nodeAt(rect.tableStart - 1)!;
      current = { ...current, table, map: TableMap.get(table) };
    }
    const map = TableMap.get(tr.doc.nodeAt(rect.tableStart - 1)!);
    const offset = axis === "row" ? index * map.width + rect.left : rect.top * map.width + index;
    active = null;
    view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(rect.tableStart + map.map[offset] + 1))));
    view.focus();
  };
  const addBottom = button(controls, "表尾添加行", "+", () => insert("row", true));
  let rowDrag: { id: number; y: number; count: number } | null = null;
  let skipAddClick = false;
  addBottom.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    skipAddClick = false;
    rowDrag = { id: event.pointerId, y: event.clientY, count: 1 };
    addBottom.setPointerCapture(event.pointerId);
  });
  addBottom.addEventListener("pointermove", event => {
    if (rowDrag?.id !== event.pointerId) return;
    rowDrag.count = Math.min(20, Math.max(1, 1 + Math.floor((event.clientY - rowDrag.y) / 24)));
    addBottom.textContent = rowDrag.count === 1 ? "+" : `+${rowDrag.count}`;
  });
  addBottom.addEventListener("pointerup", event => {
    if (rowDrag?.id !== event.pointerId) return;
    const { count } = rowDrag;
    rowDrag = null;
    addBottom.textContent = "+";
    if (count > 1) { skipAddClick = true; insert("row", true, count); }
  });
  addBottom.addEventListener("pointercancel", () => { rowDrag = null; addBottom.textContent = "+"; });
  addBottom.addEventListener("click", event => {
    if (skipAddClick) { skipAddClick = false; event.stopImmediatePropagation(); }
  }, true);
  const addRight = button(controls, "表尾添加列", "+", () => insert("column", true));
  const addBetweenRows = button(controls, "在分割线下方插行", "+", () => insert("row", false));
  const addBetweenCols = button(controls, "在分割线右侧插列", "+", () => insert("column", false));
  row.className = "desk-table-grip row";
  col.className = "desk-table-grip column";
  const indicator = document.createElement("div");
  indicator.className = "desk-table-drop";
  indicator.hidden = true;
  controls.append(indicator);
  const action = (axis: NonNullable<typeof active>, label: string, run: () => void) => {
    const el = button(menu, label, label, () => { run(); view.focus(); refresh(); });
    el.dataset.axis = axis;
    return el;
  };
  const insertNear = (after: boolean) => {
    const rect = selectedRect(view.state);
    const index = after ? rect.bottom : Math.max(1, rect.top);
    view.dispatch(addRow(view.state.tr, rect, index));
  };
  action("row", "上插行", () => insertNear(false));
  action("row", "下插行", () => insertNear(true));
  action("row", "清空", () => deleteCellSelection(view.state, view.dispatch));
  const removeRow = action("row", "删除行", () => deleteRow(view.state, view.dispatch));
  action("column", "左对齐", () => align("left"));
  action("column", "居中", () => align("center"));
  action("column", "右对齐", () => align("right"));
  const removeCol = action("column", "删除列", () => deleteColumn(view.state, view.dispatch));
  action("table", "复制 TSV", () => {
    const { table } = selectedRect(view.state);
    const rows: string[] = [];
    table.forEach(row => {
      const cells: string[] = [];
      row.forEach(cell => cells.push(cell.textBetween(0, cell.content.size, " ", " ").replace(/[\t\r\n]/g, " ")));
      rows.push(cells.join("\t"));
    });
    void navigator.clipboard.writeText(rows.join("\n")).catch(console.error);
  });
  action("table", "复制 Markdown", () => {
    void navigator.clipboard.writeText(copyMarkdown(selectedRect(view.state).table)).catch(console.error);
  });
  const resetWidths = (rect: ReturnType<typeof selectedRect>, column?: number) => {
    const { table, tableStart, map } = rect;
    const offsets = column === undefined ? map.map : Array.from({ length: map.height }, (_, row) => map.map[row * map.width + column]);
    const tr = view.state.tr;
    for (const offset of new Set(offsets)) {
      const cell = table.nodeAt(offset)!;
      if (cell.attrs.colwidth) tr.setNodeMarkup(tableStart + offset, undefined, { ...cell.attrs, colwidth: null });
    }
    if (tr.docChanged) view.dispatch(tr);
  };
  action("table", "重置列宽", () => resetWidths(selectedRect(view.state)));
  const resetDivider = (event: MouseEvent) => {
    const position = columnResizingPluginKey.getState(view.state)?.activeHandle;
    if (position === undefined || position < 0) return;
    const cell = view.state.doc.resolve(position);
    const table = cell.node(-1), tableStart = cell.start(-1), map = TableMap.get(table);
    const range = map.findCell(position - tableStart);
    resetWidths({ table, tableStart, map, ...range }, range.right - 1);
    event.preventDefault();
  };
  view.dom.addEventListener("dblclick", resetDivider);
  action("table", "删除表格", () => deleteTable(view.state, view.dispatch));
  document.body.append(controls, menu);
  const place = (el: HTMLButtonElement, x: number, y: number, bounds: DOMRect) => {
    el.hidden = x < Math.max(9, bounds.left + 9) || x > Math.min(innerWidth - 9, bounds.right - 9) ||
      y < Math.max(10, bounds.top + 10) || y > Math.min(innerHeight - 10, bounds.bottom - 10);
    if (!el.hidden) position(el, x, y);
  };
  function refresh() {
    const selection = view.state.selection;
    if (!(selection instanceof CellSelection)) active = null;
    const blocked = view.composing || view.dom.closest("[inert]") || document.body.classList.contains("desk-source") ||
      (selection instanceof TextSelection && !selection.empty);
    controls.hidden = Boolean(blocked);
    menu.hidden = true;
    if (blocked) return;
    const viewport = editor.getBoundingClientRect();
    const search = document.querySelector("#searchbar:not([hidden])")?.getBoundingClientRect();
    if (search && search.top < viewport.top + 48) {
      const bottom = viewport.bottom;
      viewport.y = Math.max(viewport.top, search.bottom);
      viewport.height = Math.max(0, bottom - viewport.y);
    }
    if (hovered && view.dom.contains(hovered)) {
      const cellRect = hovered.getBoundingClientRect(), table = hovered.closest("table")!, box = table.getBoundingClientRect();
      const rowRect = hovered.parentElement!.getBoundingClientRect();
      const x = (cellRect.left + cellRect.right) / 2;
      const y = (rowRect.top + rowRect.bottom) / 2;
      place(row, box.left - 8, y, viewport);
      place(col, x, box.top - 9, viewport);
      place(all, box.left - 8, box.top - 9, viewport);
      place(addBottom, x, box.bottom + 10, viewport);
      place(addRight, box.right + 10, y, viewport);
      place(addBetweenRows, box.left - 8, rowRect.bottom, viewport);
      place(addBetweenCols, cellRect.right, box.top - 9, viewport);
      if (rowRect.bottom >= box.bottom - 2) addBetweenRows.hidden = true;
      if (cellRect.right >= box.right - 2) addBetweenCols.hidden = true;
    } else {
      for (const el of controls.querySelectorAll("button")) el.hidden = true;
    }
    if (!active || !(view.hasFocus() || menu.contains(document.activeElement)) || drag || !(selection instanceof CellSelection)) return;
    const cell = view.nodeDOM(selection.$headCell.pos) as HTMLElement | null;
    const anchor = cell?.getBoundingClientRect();
    if (!anchor || anchor.bottom <= viewport.top || anchor.top >= viewport.bottom) return;
    const rect = selectedRect(view.state);
    removeRow.disabled = rect.top === 0 || rect.bottom - rect.top >= rect.map.height - 1;
    removeCol.disabled = rect.right - rect.left >= rect.map.width;
    menu.dataset.axis = active;
    menu.hidden = false;
    menu.style.maxWidth = `${viewport.width}px`;
    const width = menu.offsetWidth, height = menu.offsetHeight;
    const y = anchor.top - height - 8 >= viewport.top ? anchor.top - height - 8 : anchor.bottom + 8;
    if (y + height > viewport.bottom) { menu.hidden = true; return; }
    position(menu, Math.max(viewport.left, Math.min(anchor.left, viewport.right - width)), y);
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; refresh(); }); };
  const over = (event: PointerEvent) => {
    if (drag || rowDrag || controls.contains(event.target as Node) || menu.contains(event.target as Node)) return;
    const target = event.target instanceof Element ? event.target.closest<HTMLTableCellElement>("td,th") : null;
    let next = target && view.dom.contains(target) ? target : null;
    if (!next && hovered && view.dom.contains(hovered)) {
      const box = hovered.closest("table")!.getBoundingClientRect();
      if (event.clientX >= box.left - 21 && event.clientX <= box.right + 21 &&
          event.clientY >= box.top - 21 && event.clientY <= box.bottom + 21) next = hovered;
    }
    if (next !== hovered) { hovered = next; schedule(); }
  };
  const dismiss = (event: PointerEvent) => {
    if (!controls.contains(event.target as Node) && !menu.contains(event.target as Node)) { active = null; menu.hidden = true; }
  };
  const bindDrag = (grip: HTMLButtonElement, axis: Axis) => {
    grip.addEventListener("pointerdown", event => {
      if (event.button !== 0 || !hovered) return;
      const rect = rectAtHover();
      if (!rect) return;
      const from = axis === "row" ? rect.top : rect.left;
      drag = { grip, axis, from, to: from, id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, table: hovered.closest("table")! };
      suppressClick = false;
      grip.setPointerCapture(event.pointerId);
    });
    grip.addEventListener("pointermove", event => {
      if (!drag || drag.grip !== grip || event.pointerId !== drag.id) return;
      const { table, from } = drag;
      if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
      drag.moved = true;
      menu.hidden = true;
      const rows = Array.from(table.rows);
      const items = axis === "row" ? rows : Array.from(rows[0].cells);
      const vertical = axis === "row";
      const coord = vertical ? event.clientY : event.clientX;
      const bound = (el: Element) => el.getBoundingClientRect();
      let to = items.findIndex(el => coord < (vertical ? bound(el).bottom : bound(el).right));
      if (to < 0) to = items.length - 1;
      drag.to = to;
      indicator.hidden = to === from || (vertical && Math.min(from, to) === 0);
      if (indicator.hidden) return;
      const target = bound(items[to]), box = bound(table), after = to > from;
      position(indicator, vertical ? box.left : after ? target.right : target.left, vertical ? after ? target.bottom : target.top : box.top);
      indicator.style.width = `${vertical ? box.width : 2}px`;
      indicator.style.height = `${vertical ? 2 : box.height}px`;
    });
    const finish = (event: PointerEvent) => {
      if (!drag || drag.grip !== grip || event.pointerId !== drag.id) return;
      const { from, to, moved, table } = drag;
      drag = null;
      indicator.hidden = true;
      if (!moved) return;
      suppressClick = true;
      if (event.type === "pointerup" && from !== to && (axis !== "row" || Math.min(from, to) > 0) && view.dom.contains(table)) {
        const anchor = hovered && resolve(hovered);
        if (anchor) {
          selectTableAxis(view, axis, anchor, anchor);
          const move = axis === "row" ? moveTableRow : moveTableColumn;
          active = axis;
          move({ from, to })(view.state, view.dispatch);
          view.focus();
        }
      }
      schedule();
    };
    grip.addEventListener("click", event => {
      if (suppressClick) { suppressClick = false; event.stopImmediatePropagation(); }
    }, true);
    grip.addEventListener("pointerup", finish);
    grip.addEventListener("pointercancel", finish);
  };
  bindDrag(row, "row");
  bindDrag(col, "column");
  document.addEventListener("pointermove", over);
  document.addEventListener("pointerdown", dismiss, true);
  document.addEventListener("focusin", schedule);
  document.addEventListener("focusout", schedule);
  window.addEventListener("scroll", schedule, true);
  window.addEventListener("resize", schedule);
  refresh();
  return { update: schedule, destroy() {
    closeDialog(); cancelAnimationFrame(frame);
    document.removeEventListener("pointermove", over);
    document.removeEventListener("pointerdown", dismiss, true);
    document.removeEventListener("focusin", schedule);
    document.removeEventListener("focusout", schedule);
    window.removeEventListener("scroll", schedule, true);
    window.removeEventListener("resize", schedule);
    view.dom.removeEventListener("dblclick", resetDivider);
    controls.remove(); menu.remove();
  } };
}
