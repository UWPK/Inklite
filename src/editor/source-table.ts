import { syntaxTree } from "@codemirror/language";
import type { EditorView, KeyBinding } from "@codemirror/view";

function splitCells(line: string): string[] {
  const cells: string[] = [];
  let start = 0;
  let ticks = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\" && !ticks) { i++; continue; }
    if (line[i] === "`") {
      const count = /^`+/.exec(line.slice(i))![0].length;
      if (count === ticks) ticks = 0;
      else if (!ticks && new RegExp(`(^|[^\x60])\x60{${count}}(?!\x60)`).test(line.slice(i + count))) ticks = count;
      i += count - 1;
    } else if (line[i] === "|" && !ticks) {
      cells.push(line.slice(start, i).trim());
      start = i + 1;
    }
  }
  cells.push(line.slice(start).trim());
  if (line.trimStart().startsWith("|")) cells.shift();
  if (start === line.trimEnd().length && cells[cells.length - 1] === "") cells.pop();
  return cells;
}

function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    if (/\p{Mark}/u.test(char)) continue;
    width += /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60]/u.test(char) && !/[\uff61-\uff9f]/u.test(char) ? 2 : 1;
  }
  return width;
}

function editTable(view: EditorView, step: number): boolean {
  if (view.composing || !view.state.selection.main.empty || view.state.selection.ranges.length !== 1) return false;
  const { state } = view;
  const head = state.selection.main.head;
  let table = syntaxTree(state).resolveInner(head, -1);
  if (table.name !== "Table" && !table.parent) table = syntaxTree(state).resolveInner(head, 1);
  while (table.name !== "Table" && table.parent) table = table.parent;
  if (table.name !== "Table" || table.parent?.name !== "Document") return false;
  const raw = state.sliceDoc(table.from, table.to);
  const lines = raw.split(/\r?\n/);
  const indentation = /^[ \t]*/.exec(lines[0])![0];
  if (lines.some(line => !line.startsWith(indentation))) return false;
  const rows = lines.map(splitCells);
  const columns = rows[1]?.length;
  if (!columns || rows.some(row => row.length !== columns) || !rows[1].every(cell => /^:?-+:?$/.test(cell))) return false;
  const lineNumber = state.doc.lineAt(head).number - state.doc.lineAt(table.from).number;
  const line = lines[lineNumber];
  const local = head - state.doc.lineAt(head).from - (lineNumber === 0 ? table.from - state.doc.lineAt(head).from : 0);
  const before = line.slice(0, local);
  let column = Math.max(0, Math.min(columns - 1, splitCells(before + "x").length - 1));
  let row = lineNumber;
  if (step) {
    column += step;
    if (column === columns) { column = 0; row++; }
    if (column < 0) { column = columns - 1; row--; }
    if (row === 1) row += step;
    if (row < 0 || row >= rows.length) return false;
  }
  const widths = rows[1].map(cell => 3 + Number(cell.startsWith(":")) + Number(cell.endsWith(":")));
  rows.forEach((cells, r) => { if (r !== 1) cells.forEach((cell, c) => { widths[c] = Math.max(widths[c], displayWidth(cell)); }); });
  let destination = 0;
  let offset = 0;
  const output = rows.map((cells, r) => {
    let result = indentation + "|";
    cells.forEach((cell, c) => {
      if (r === row && c === column) destination = offset + result.length + 1 + (step ? cell.length : 0);
      if (r === 1) {
        const left = cell.startsWith(":") ? ":" : "";
        const right = cell.endsWith(":") ? ":" : "";
        result += ` ${left}${"-".repeat(widths[c] - left.length - right.length)}${right} |`;
      } else {
        result += ` ${cell}${" ".repeat(widths[c] - displayWidth(cell))} |`;
      }
    });
    offset += result.length + 1;
    return result;
  }).join(state.lineBreak);
  view.dispatch({
    changes: raw === output ? undefined : { from: table.from, to: table.to, insert: output },
    selection: { anchor: table.from + destination },
    scrollIntoView: true,
  });
  return true;
}

export const sourceTableKeys: KeyBinding[] = [
  { key: "Tab", run: view => editTable(view, 1), shift: view => editTable(view, -1) },
  { key: "Alt-Shift-f", run: view => editTable(view, 0) },
];
