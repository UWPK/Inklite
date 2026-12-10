import { isAcademicReferencesHeading } from "../ui/academic-themes";

/** Enhance a detached, already-sanitized document for academic printing. */
export function enhanceAcademicPrint(root: HTMLElement): void {
  markFigures(root);
  markTables(root);
  markReferences(root);
}

type CaptionKind = "figure" | "table";
const captionLabel = /^\s*(图|表|fig(?:ure)?\.?|table)\s*(\d+(?:[.．-]\d+)*[a-z]?|[一二三四五六七八九十百]+)(?=$|[\s:：.．、—–-])/i;
const tableNumber = /^[+−-]?\d+(?:[.,]\d+)*\s*[%％]?(?:\s*[±/]\s*[+−-]?\d+(?:[.,]\d+)*\s*[%％]?)*$/;

/** Require a numbered caption and a clear boundary after its number. */
function captionKind(element: Element): CaptionKind | null {
  if (element.tagName !== "P" && element.tagName !== "FIGCAPTION" && element.tagName !== "CAPTION") return null;
  const text = element.textContent ?? "";
  const match = captionLabel.exec(text);
  if (!match) return null;
  const tail = text.slice(match[0].length).replace(/^[\s:：.．、—–-]+/, "");
  // A prose sentence referring to a nearby illustration is not its caption.
  if (/^(?:shows?|illustrates?|demonstrates?|depicts?|presents?|compares?|reveals?|indicates?|is\b|are\b|展示|显示|说明|表明|所示|给出|提供|代表|比较|揭示|反映)/i.test(tail)) return null;
  return /^(?:图|fig)/i.test(match[1]) ? "figure" : "table";
}

function markCaption(caption: Element, className: string): void {
  caption.classList.add(className);
  if (caption.querySelector(".academic-caption-label")) return;
  const content = caption.querySelector(":scope > p:only-child") ?? caption;
  const match = captionLabel.exec(content.textContent ?? "");
  if (!match) return;

  const doc = caption.ownerDocument;
  const nodes = doc.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  let remaining = match[0].length;
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    const length = (node as Text).length;
    if (remaining > length) {
      remaining -= length;
      continue;
    }
    const range = doc.createRange();
    range.selectNodeContents(content);
    range.setEnd(node, remaining);
    const label = doc.createElement("span");
    label.className = "academic-caption-label";
    label.append(range.extractContents());
    range.insertNode(label);
    return;
  }
}

function imageOnlyParagraph(element: Element): element is HTMLParagraphElement {
  return element.tagName === "P" && Boolean(element.querySelector("img")) && !(element.textContent ?? "").trim();
}

function markFigures(root: HTMLElement): void {
  for (const figure of root.querySelectorAll<HTMLElement>("figure")) {
    if (!figure.querySelector("img")) continue;
    figure.classList.add("academic-figure");
    const existing = figure.querySelector<HTMLElement>(":scope > figcaption");
    if (existing) markCaption(existing, "academic-figure-caption");
    else {
      const next = figure.nextElementSibling;
      const before = figure.previousElementSibling;
      if (next && captionKind(next) === "figure") addFigureCaption(figure, next);
      else if (before && captionKind(before) === "figure") addFigureCaption(figure, before, true);
    }
  }
  for (const paragraph of root.querySelectorAll<HTMLParagraphElement>("p")) {
    if (!imageOnlyParagraph(paragraph)) continue;
    paragraph.classList.add("academic-image-only");
    if (paragraph.closest("figure, table")) continue;
    const next = paragraph.nextElementSibling;
    const before = paragraph.previousElementSibling;
    const afterCaption = next && captionKind(next) === "figure" ? next : null;
    const beforeCaption = !afterCaption && before && captionKind(before) === "figure" ? before : null;
    if (!afterCaption && !beforeCaption) continue;
    const figure = root.ownerDocument.createElement("figure");
    figure.className = "academic-figure";
    (beforeCaption ?? paragraph).before(figure);
    if (beforeCaption) addFigureCaption(figure, beforeCaption);
    figure.append(paragraph);
    if (afterCaption) addFigureCaption(figure, afterCaption);
  }
}

function addFigureCaption(figure: HTMLElement, caption: Element, before = false): void {
  const figcaption = figure.ownerDocument.createElement("figcaption");
  figcaption.className = "academic-figure-caption";
  if (before) figure.prepend(figcaption);
  else figure.append(figcaption);
  figcaption.append(caption);
  markCaption(figcaption, "academic-figure-caption");
}

function markTables(root: HTMLElement): void {
  for (const table of root.querySelectorAll<HTMLTableElement>("table")) {
    if (table.caption) markCaption(table.caption, "academic-table-caption");
    const before = table.previousElementSibling;
    if (before && captionKind(before) === "table") markCaption(before, "academic-table-caption");
    const after = table.nextElementSibling;
    if (after && captionKind(after) === "table" && after.nextElementSibling?.tagName !== "TABLE") {
      markCaption(after, "academic-table-caption-after");
    }
    for (const cell of table.querySelectorAll("td,th")) {
      if (tableNumber.test((cell.textContent ?? "").trim())) cell.classList.add("academic-table-number");
    }
    const firstBodyRow = Array.from(table.rows).find((row) => row.parentElement === table || row.parentElement?.tagName === "TBODY");
    if (!table.tHead && firstBodyRow && firstBodyRow.cells.length > 0
      && Array.from(firstBodyRow.cells).every((cell) => cell.tagName === "TH" && cell.rowSpan === 1)) {
      table.createTHead().append(firstBodyRow);
    }
    if (!table.rows.length) continue;
    let footer = table.tFoot;
    if (!footer) {
      footer = table.ownerDocument.createElement("tfoot");
      table.append(footer);
    }
    footer.classList.add("academic-table-footer");
    if (footer.querySelector(":scope > tr.academic-footer-line")) continue;
    const width = tableWidth(table);
    const row = table.ownerDocument.createElement("tr");
    row.className = "academic-footer-line";
    row.setAttribute("aria-hidden", "true");
    const cell = table.ownerDocument.createElement("td");
    cell.colSpan = Math.max(1, width);
    row.append(cell);
    footer.append(row);
  }
}

/** Count physical columns, accounting for cells carried over by row spans. */
function tableWidth(table: HTMLTableElement): number {
  const rows = Array.from(table.rows);
  const spans: number[] = [];
  let width = 0;
  let declaredColumns = 0;
  for (const group of table.querySelectorAll<HTMLTableColElement>(":scope > colgroup")) {
    const columns = Array.from(group.querySelectorAll<HTMLTableColElement>(":scope > col"));
    declaredColumns += columns.length ? columns.reduce((total, column) => total + column.span, 0) : group.span;
  }
  width = declaredColumns;
  for (const row of rows) {
    let column = 0;
    for (const cell of Array.from(row.cells)) {
      const colspan = Math.max(1, cell.colSpan);
      while (Array.from({ length: colspan }, (_, i) => spans[column + i] || 0).some(Boolean)) column++;
      const section = row.parentElement;
      const sectionRows = section && "rows" in section ? Array.from((section as HTMLTableSectionElement).rows) : rows;
      const rowspan = cell.rowSpan === 0 ? sectionRows.length - sectionRows.indexOf(row) : Math.max(1, cell.rowSpan);
      for (let i = 0; i < colspan; i++) spans[column + i] = rowspan;
      column += colspan;
    }
    width = Math.max(width, column, spans.length);
    for (let i = 0; i < spans.length; i++) spans[i] = Math.max(0, (spans[i] || 0) - 1);
  }
  return width;
}

function markReferences(root: HTMLElement): void {
  let referenceLevel: number | null = null;
  const nodes = root.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6,p,li");
  for (const node of nodes) {
    if (node.closest("table,figure,pre,blockquote")) continue;
    if (/^H[1-6]$/.test(node.tagName)) {
      const level = Number(node.tagName[1]);
      if (isAcademicReferencesHeading(node.textContent ?? "")) {
        node.classList.add("academic-references");
        referenceLevel = level;
      }
      else if (referenceLevel !== null && level <= referenceLevel) referenceLevel = null;
      continue;
    }
    if (referenceLevel === null || (node.tagName === "P" && node.closest("li"))) continue;
    const text = (node.textContent ?? "").trimStart();
    if (/^(?:\[\s*\d+\s*\]|［\s*\d+\s*］|【\s*\d+\s*】|\(\s*\d+\s*\)|（\s*\d+\s*）)/.test(text)) {
      node.classList.add("academic-reference-entry");
    }
  }
}
