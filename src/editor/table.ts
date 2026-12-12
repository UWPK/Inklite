import { Editor, commandsCtx, serializerCtx } from "@milkdown/kit/core";
import { insertTableCommand, setAlignCommand } from "@milkdown/kit/preset/gfm";
import { $nodeSchema, $prose, $remark } from "@milkdown/kit/utils";
import { Plugin, TextSelection } from "@milkdown/kit/prose/state";
import { DOMParser as ProseDOMParser, Fragment, type Node as PMNode } from "@milkdown/kit/prose/model";
import { sanitizeTableClipboard } from "../sanitize";
import { restoreClipboardMarkup } from "./math-paste";
import { addRowAfter, selectedRect, isInTable, CellSelection, columnResizing, TableMap } from "@milkdown/kit/prose/tables";
import type { EditorView } from "@milkdown/kit/prose/view";
import { handleFullAxisShiftClick, escapeCellSelection } from "./table-selection";
import { tableKeyDown } from "./table-keymap";
import { tableHandles } from "./table-handles";
import "./rich.css";

type MarkdownNode = { type: string; value?: unknown; children?: MarkdownNode[] };
const parseTableBreaks = $remark("tableBreaks", () => () => (tree: MarkdownNode) => {
  function visit(node: MarkdownNode, inCell = false) {
    const cell = inCell || node.type === "tableCell";
    if (cell && node.type === "html" && /^<br\s*\/?>$/i.test(String(node.value))) {
      node.type = "tableBreak";
      delete node.value;
    }
    node.children?.forEach(child => visit(child, cell));
  }
  visit(tree);
});

const tableBreak = $nodeSchema("table_break", () => ({
  inline: true,
  group: "inline",
  toDOM: () => ["br"],
  parseMarkdown: {
    match: node => node.type === "tableBreak",
    runner: (state, _node, type) => { state.addNode(type); },
  },
  toMarkdown: {
    match: node => node.type.name === "table_break",
    runner: (state) => { state.addNode("html", undefined, "<br>"); },
  },
}));
export const tableBreaks = [parseTableBreaks, tableBreak].flat();

export function insertTable(editor: Editor, rows: number, columns: number): void {
  if (!Number.isInteger(rows) || !Number.isInteger(columns) || rows < 1 || columns < 1 || rows > 50 || columns > 20) return;
  editor.action((ctx) => { ctx.get(commandsCtx).call(insertTableCommand.key, { row: rows, col: columns }); });
}

export const tableColumnResize = $prose(() => columnResizing({ handleWidth: 5, cellMinWidth: 56 }));

export const tableInteractions = $prose((ctx) => new Plugin({
  props: {
    handlePaste(view, event) { return pasteHtmlTable(view, event) || pasteTsvTable(view, event); },
    handleDOMEvents: { mousedown(view, event) { return handleFullAxisShiftClick(view, event); } },
    handleKeyDown(view, event) {
      if (view.composing || event.isComposing || event.keyCode === 229) return false;
      if (escapeCellSelection(view, event)) return true;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "t") {
        event.preventDefault(); showTableDialog(view); return true;
      }
      if (!isInTable(view.state)) return false;
      if (tableKeyDown(view, event)) return true;
      if (!event.shiftKey && !event.altKey && (event.ctrlKey || event.metaKey) && event.key === "Enter") return addRowAfter(view.state, view.dispatch);
      return false;
    },
  },
  view: view => tableHandles(
    view,
    align => ctx.get(commandsCtx).call(setAlignCommand.key, align),
    closeTableDialog,
    table => ctx.get(serializerCtx)(view.state.doc.copy(Fragment.from(table))),
  ),
}));

let dismissTableDialog: ((restoreFocus: boolean) => void) | null = null;

/** Close an open picker before switching documents or editor modes. */
export function closeTableDialog(): void { dismissTableDialog?.(false); }

export function showTableDialog(view: EditorView): void {
  if (isInTable(view.state)) return;
  const old = document.querySelector<HTMLElement>(".desk-table-dialog");
  if (old) { old.querySelector<HTMLElement>("[tabindex='0']")?.focus(); return; }
  const dialog = document.createElement("div");
  dialog.className = "desk-table-dialog";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-label", "插入表格");
  const label = document.createElement("div");
  label.className = "desk-table-size";
  label.setAttribute("aria-live", "polite");
  const grid = document.createElement("div");
  grid.className = "desk-table-grid";
  grid.setAttribute("role", "grid");
  grid.setAttribute("aria-label", "选择表格行列数");
  const maxRows = 10, maxColumns = 8;
  const cells: HTMLButtonElement[][] = [];
  let selectedRow = 2, selectedColumn = 2;
  const select = (rows: number, columns: number, focus = false) => {
    selectedRow = Math.max(1, Math.min(maxRows, rows));
    selectedColumn = Math.max(1, Math.min(maxColumns, columns));
    label.textContent = `${selectedRow} 行 × ${selectedColumn} 列${selectedRow === 1 ? "（插入时至少 2 行）" : ""}`;
    for (let r = 1; r <= maxRows; r++) for (let c = 1; c <= maxColumns; c++) {
      const cell = cells[r - 1][c - 1];
      cell.classList.toggle("selected", r <= selectedRow && c <= selectedColumn);
      cell.tabIndex = r === selectedRow && c === selectedColumn ? 0 : -1;
    }
    if (focus) cells[selectedRow - 1][selectedColumn - 1].focus();
  };
  const close = (restoreFocus = false) => {
    document.removeEventListener("pointerdown", outside, true);
    dialog.remove();
    if (dismissTableDialog === close) dismissTableDialog = null;
    if (restoreFocus) view.focus();
  };
  const outside = (event: PointerEvent) => {
    if (event.target instanceof Node && !dialog.contains(event.target)) close(false);
  };
  dismissTableDialog = close;
  document.addEventListener("pointerdown", outside, true);
  const insert = () => {
    const schema = view.state.schema;
    const mkCells = (header: boolean) => Array.from({ length: selectedColumn }, () => schema.nodes[header ? "table_header" : "table_cell"].createAndFill()!);
    const rows = [schema.nodes.table_header_row.create(null, mkCells(true)), ...Array.from({ length: Math.max(2, selectedRow) - 1 }, () => schema.nodes.table_row.create(null, mkCells(false)))];
    view.dispatch(view.state.tr.replaceSelectionWith(schema.nodes.table.create(null, rows)).scrollIntoView());
    close(true);
  };
  for (let r = 1; r <= maxRows; r++) {
    const row = document.createElement("div"); row.setAttribute("role", "row");
    const line: HTMLButtonElement[] = [];
    for (let c = 1; c <= maxColumns; c++) {
      const cell = document.createElement("button"); cell.type = "button"; cell.setAttribute("role", "gridcell");
      cell.setAttribute("aria-label", `${r} 行 ${c} 列`);
      cell.addEventListener("pointerenter", () => select(r, c));
      cell.addEventListener("focus", () => select(r, c));
      cell.addEventListener("click", () => { select(r, c); insert(); });
      line.push(cell); row.append(cell);
    }
    cells.push(line); grid.append(row);
  }
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); return; }
    const delta: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const move = delta[event.key];
    if (move) { event.preventDefault(); select(selectedRow + move[0], selectedColumn + move[1], true); }
  });
  dialog.append(label, grid);
  document.body.append(dialog);
  const bounds = view.dom.closest("#editor")?.getBoundingClientRect() ?? view.dom.getBoundingClientRect();
  if (bounds.width > 0 && bounds.height > 0) {
    dialog.style.maxWidth = `${bounds.width}px`;
    dialog.style.maxHeight = `${bounds.height}px`;
    dialog.style.left = `${Math.max(bounds.left, Math.min(bounds.left + (bounds.width - dialog.offsetWidth) / 2, bounds.right - dialog.offsetWidth))}px`;
    dialog.style.top = `${Math.max(bounds.top, Math.min(bounds.top + 32, bounds.bottom - dialog.offsetHeight))}px`;
    const search = document.querySelector<HTMLElement>("#searchbar:not([hidden])");
    if (search && overlaps(dialog.getBoundingClientRect(), search.getBoundingClientRect())) {
      const searchRect = search.getBoundingClientRect();
      const below = Math.min(bounds.bottom, searchRect.bottom + 8);
      dialog.style.top = `${below}px`;
      dialog.style.maxHeight = `${Math.max(0, bounds.bottom - below)}px`;
    }
  }
  select(2, 2, true);
}
function overlaps(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}
function pasteTsvTable(view: EditorView, event: ClipboardEvent): boolean {
  if (view.composing || view.state.selection.$from.parent.type.spec.code) return false;
  const text = event.clipboardData?.getData("text/plain");
  if (!text?.includes("\t") || text.length > 1_000_000) return false;
  const rows = text.replace(/\r\n?|\n/g, "\n").replace(/\n$/, "").split("\n").map(line => line.split("\t"));
  if (!isInTable(view.state) && (rows.length < 2 || rows.every(row => !row[0].trim()))) return false;
  const width = rows[0].length;
  if (width < 2 || width > 100 || rows.length > 1000 || rows.some(row => row.length !== width)) return false;
  const { schema } = view.state;
  const grid = rows.map(row => row.map(value => schema.nodes.paragraph.create(null, value ? schema.text(value) : null)));
  return pasteGrid(view, event, grid, width);
}

/** Expand merged cells into a rectangular Markdown-compatible grid. */
function pasteHtmlTable(view: EditorView, event: ClipboardEvent): boolean {
  if (view.composing || view.state.selection.$from.parent.type.spec.code) return false;
  const html = event.clipboardData?.getData("text/html");
  if (!html || !/<table[\s>]/i.test(html)) return false;
  const body = new DOMParser().parseFromString(sanitizeTableClipboard(html), "text/html").body;
  const tables = body.querySelectorAll("table");
  if (tables.length !== 1) return false;
  const table = tables[0] as HTMLTableElement;
  const outside = body.cloneNode(true) as HTMLElement;
  outside.querySelector("table")?.remove();
  if (outside.textContent?.trim()) return false;
  restoreClipboardMarkup(table);
  const rows = Array.from(table.rows);
  if (!rows.length) return false;
  const grid: Array<Array<PMNode | null | undefined>> = [];
  const schema = view.state.schema;
  const parser = ProseDOMParser.fromSchema(schema);
  const makeParagraph = (element: HTMLTableCellElement) => {
    const parsed = parser.parse(element);
    const inline: PMNode[] = [];
    let seenBlock = false;
    parsed.descendants((node) => {
      if (node.isTextblock) {
        if (seenBlock) inline.push(schema.nodes.table_break.create());
        seenBlock = true;
        node.content.forEach((child) => inline.push(child.type.name === "hardbreak" ? schema.nodes.table_break.create() : child));
        return false;
      }
      return true;
    });
    return schema.nodes.paragraph.create(null, Fragment.fromArray(inline));
  };
  for (let r = 0; r < rows.length; r++) {
    grid[r] ??= [];
    let column = 0;
    for (const element of Array.from(rows[r].cells)) {
      while (grid[r][column] !== undefined) column++;
      const colspan = element.colSpan || 1;
      const rowspan = element.rowSpan || rows.length - r;
      if (colspan > 100 || rowspan > 100 || column + colspan > 100 || rows.length > 1000) return false;
      const paragraph = makeParagraph(element);
      for (let y = r; y < Math.min(rows.length, r + rowspan); y++) {
        grid[y] ??= [];
        for (let x = column; x < column + colspan; x++) {
          if (grid[y][x] === undefined) grid[y][x] = y === r && x === column ? paragraph : null;
        }
      }
      column += colspan;
    }
  }
  const width = Math.max(...grid.map((row) => row.length));
  if (!width) return false;
  return pasteGrid(view, event, grid, width);
}

function pasteGrid(view: EditorView, event: ClipboardEvent, grid: Array<Array<PMNode | null | undefined>>, width: number): boolean {
  const { schema } = view.state;
  const makeRow = (row: Array<PMNode | null | undefined>, header: boolean) => {
    const cell = schema.nodes[header ? "table_header" : "table_cell"];
    return schema.nodes[header ? "table_header_row" : "table_row"].create(null,
      Array.from({ length: width }, (_, col) => cell.create(null, row[col] ?? schema.nodes.paragraph.create())));
  };
  const nodes = grid.map((row, index) => makeRow(row, index === 0));
  if (nodes.length === 1) nodes.push(makeRow([], false));
  const node = schema.nodes.table.create(null, nodes);
  if (isInTable(view.state)) {
    const selection = view.state.selection;
    const rect = selectedRect(view.state);
    if (selection instanceof CellSelection && selection.$anchorCell.pos !== selection.$headCell.pos
      && rect.bottom - rect.top >= grid.length && rect.right - rect.left >= width) {
      const tr = view.state.tr;
      selection.forEachCell((cell, pos) => {
        const location = rect.map.findCell(pos - rect.tableStart);
        const row = (location.top - rect.top) % grid.length;
        const column = (location.left - rect.left) % width;
        const paragraph = grid[row][column] ?? schema.nodes.paragraph.create();
        const start = tr.mapping.map(pos + 1);
        const end = tr.mapping.map(pos + cell.nodeSize - 1);
        tr.replaceWith(start, end, paragraph);
      });
      view.dispatch(tr);
      event.preventDefault();
      return true;
    }
    const { table, tableStart, map, top, left } = rect;
    const height = Math.max(map.height, top + grid.length);
    const columns = Math.max(map.width, left + width);
    const tr = view.state.tr;
    if (height > map.height || columns > map.width) {
      const rows = Array.from({ length: height }, (_, r) => {
        const original = r < map.height ? table.child(r) : null;
        const type = r === 0 ? schema.nodes.table_header : schema.nodes.table_cell;
        const cells = Array.from({ length: columns }, (_, c) => {
          const existing = original && c < original.childCount ? original.child(c) : null;
          const alignment = c < map.width ? table.firstChild?.child(c).attrs.alignment : null;
          return existing ?? type.createAndFill({ alignment })!;
        });
        return (r === 0 ? schema.nodes.table_header_row : schema.nodes.table_row).create(original?.attrs, cells);
      });
      tr.replaceWith(tableStart - 1, tableStart - 1 + table.nodeSize, table.copy(Fragment.fromArray(rows)));
    }
    const destination = TableMap.get(tr.doc.nodeAt(tableStart - 1)!);
    for (let r = grid.length - 1; r >= 0; r--) for (let c = width - 1; c >= 0; c--) {
      const pos = tableStart + destination.map[(top + r) * columns + left + c];
      const cell = tr.doc.nodeAt(pos)!;
      tr.replaceWith(pos + 1, pos + cell.nodeSize - 1, grid[r][c] ?? schema.nodes.paragraph.create());
    }
    const first = tableStart + destination.map[top * columns + left];
    view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(first + 1))).scrollIntoView());
  } else {
    view.dispatch(view.state.tr.replaceSelectionWith(node).scrollIntoView());
  }
  event.preventDefault();
  return true;
}