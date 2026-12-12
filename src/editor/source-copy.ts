import { GFM, parser } from "@lezer/markdown";
import type { EditorState, SelectionRange } from "@codemirror/state";
import { splitFrontMatter } from "./frontmatter";

const markdownParser = parser.configure(GFM);

export type SourceCopyMode = "original" | "safe" | "compact";

type Line = { text: string; ending: string; start: number };
function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  const re = /([^\r\n]*)(\r\n|\r|\n|$)/g;
  for (const match of text.matchAll(re)) {
    if (!match[0]) break;
    lines.push({ text: match[1], ending: match[2], start: match.index! });
  }
  return lines;
}
export function protectedLines(text: string): Set<number> {
  const lines = linesOf(text);
  const protectedLine = new Set<number>();
  if (!lines.length) return protectedLine;
  // The parser describes nested fenced/indented code and HTML, including their
  // internal blank lines. Keep their source bytes untouched.
  const intervals: { from: number; to: number; code: boolean }[] = [];
  const codeLines = new Set<number>();
  markdownParser.parse(text).iterate({
    enter(node) {
      if (["FencedCode", "CodeBlock", "HTMLBlock"].includes(node.name)) intervals.push({ from: node.from, to: node.to, code: node.name !== "HTMLBlock" });
    },
  });
  intervals.sort((a, b) => a.from - b.from);
  let next = 0, protectedUntil = -1, codeUntil = -1;
  for (let i = 0; i < lines.length; i++) {
    while (next < intervals.length && intervals[next].from <= lines[i].start) {
      const interval = intervals[next++];
      protectedUntil = Math.max(protectedUntil, interval.to);
      if (interval.code) codeUntil = Math.max(codeUntil, interval.to);
    }
    if (lines[i].start < protectedUntil) protectedLine.add(i);
    if (lines[i].start < codeUntil) codeLines.add(i);
  }
  const front = splitFrontMatter(text);
  const frontLength = front.frontMatter ? front.bom.length + front.frontMatter.text.length : 0;
  let frontEnd = -1;
  for (let i = 0; i < lines.length && lines[i].start < frontLength; i++) {
    protectedLine.add(i);
    frontEnd = i;
  }
  // Markdown parsers may stop an HTML block at an empty line even when an
  // explicit closing tag follows. Keep complete raw containers together.
  const htmlLines = new Set<number>();
  let html: { tag: string; depth: number } | undefined;
  let comment = false;
  const voidTags = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
  for (let i = 0; i < lines.length; i++) {
    const value = lines[i].text;
    if (comment) { htmlLines.add(i); if (value.includes("-->")) comment = false; continue; }
    if (html) {
      htmlLines.add(i);
      let markup = value.replace(/<!--.*?-->/g, "");
      const commentStart = markup.indexOf("<!--");
      if (commentStart >= 0) { markup = markup.slice(0, commentStart); comment = true; }
      const tags = markup.matchAll(/<\/?([A-Za-z][\w:-]*)\b[^>]*>/g);
      for (const tag of tags) {
        if (tag[1].toLowerCase() !== html.tag) continue;
        if (tag[0].startsWith("</")) html.depth--;
        else if (!tag[0].endsWith("/>") && !voidTags.has(html.tag)) html.depth++;
      }
      if (html.depth <= 0) html = undefined;
      continue;
    }
    if (codeLines.has(i) || i <= frontEnd) continue;
    if (/^\s*(?:>\s*)*<!--/.test(value)) {
      htmlLines.add(i); comment = !value.includes("-->"); continue;
    }
    const match = /^\s*(?:>\s*)*<([A-Za-z][\w:-]*)\b[^>]*>/.exec(value);
    if (!match) continue;
    const tag = match[1].toLowerCase();
    htmlLines.add(i);
    if (!voidTags.has(tag) && !match[0].endsWith("/>")) {
      let depth = 1;
      const remainder = value.slice(match[0].length).replace(/<!--.*?-->/g, "");
      for (const part of remainder.matchAll(/<\/?([A-Za-z][\w:-]*)\b[^>]*>/g)) {
        if (part[1].toLowerCase() !== tag) continue;
        if (part[0].startsWith("</")) depth--;
        else if (!part[0].endsWith("/>")) depth++;
      }
      if (depth > 0) html = { tag, depth };
    }
  }
  for (const i of htmlLines) protectedLine.add(i);
  // Preserve nested fences even when a blank line lacks its quote/list prefix.
  let fence: { from: number; char: string; length: number } | undefined;
  for (let i = 0; i < lines.length; i++) {
    if (htmlLines.has(i) || i <= frontEnd) continue;
    const match = /^\s*(?:(?:>\s*)|(?:[-+*]\s+)|(?:\d+[.)]\s+))*(`{3,}|~{3,})(.*)$/.exec(lines[i].text);
    if (!match) continue;
    const marker = match[1];
    if (!fence) fence = { from: i, char: marker[0], length: marker.length };
    else if (marker[0] === fence.char && marker.length >= fence.length && /^\s*$/.test(match[2])) {
      for (let n = fence.from; n <= i; n++) protectedLine.add(n);
      fence = undefined;
    }
  }
  if (fence) for (let i = fence.from; i < lines.length; i++) protectedLine.add(i);
  // Bracket display math is likewise invisible to the Markdown syntax tree.
  // Only a closed block protects its contents; prose and escaped delimiters do not.
  let bracketOpening: { line: number; closing: string } | undefined;
  for (let i = 0; i < lines.length; i++) {
    if (protectedLine.has(i)) continue;
    const value = lines[i].text;
    if (bracketOpening === undefined) {
      const opener = /^\s*(?:(?:>\s*)|(?:[-+*]\s+)|(?:\d+[.)]\s+))*(\\{1,2})\[(.*)$/.exec(value);
      if (!opener) continue;
      bracketOpening = { line: i, closing: opener[1] + "]" };
    }
    if (/\\+\][\t ]*$/.exec(value)?.[0].trimEnd() === bracketOpening.closing) {
      for (let n = bracketOpening.line; n <= i; n++) protectedLine.add(n);
      bracketOpening = undefined;
    }
  }
  // Lezer does not model display math. Recognize delimiters even under lists
  // and blockquotes, while ignoring delimiters already inside code/HTML.
  const twoDollars = /(?:^|[^\\$])(?:\\\\)*\$\$(?!\$)/;
  const twoDollarsAtEnd = /(?:^|[^\\$])(?:\\\\)*\$\$[\t ]*$/;
  let opening: { line: number; width: number } | undefined;
  for (let i = 0; i < lines.length; i++) {
    if (protectedLine.has(i)) continue;
    const value = lines[i].text;
    const match = /^\s*(?:(?:>\s*)|(?:[-+*]\s+)|(?:\d+[.)]\s+))*(\${2,})(.*)$/.exec(value);
    const bareFence = match && /^[\t ]*$/.test(match[2]);
    if (!opening && match) {
      const width = match[1].length;
      if (width === 2 && twoDollarsAtEnd.test(match[2])) protectedLine.add(i);
      else if (bareFence || (width === 2 && !twoDollars.test(match[2]))) opening = { line: i, width };
    } else if (opening && ((bareFence && match[1].length >= opening.width) || (opening.width === 2 && twoDollarsAtEnd.test(value)))) {
      for (let n = opening.line; n <= i; n++) protectedLine.add(n);
      opening = undefined;
    }
  }
  if (opening) for (let i = opening.line; i < lines.length; i++) protectedLine.add(i);
  return protectedLine;
}
function signature(text: string): string {
  return markdownParser.parse(text).toString();
}
function blank(line: Line): boolean { return /^[\t ]*$/.test(line.text); }
function structural(line: Line | undefined): boolean {
  if (!line) return true;
  return /^(?: {4}|\t| {0,3}(?:>|[-+*]\s|\d+[.)]\s|\${2,}|<|\|))/.test(line.text)
    || /\|/.test(line.text);
}
function compress(text: string, mode: SourceCopyMode, protectedLine: Set<number>, baseLine = 0): string {
  if (mode === "original" || !text) return text;
  const lines = linesOf(text);
  const removed = new Set<number>();
  const groups: number[][] = [];
  for (let i = 0; i < lines.length;) {
    if (!blank(lines[i]) || protectedLine.has(baseLine + i)) { i++; continue; }
    const group: number[] = [];
    while (i < lines.length && blank(lines[i]) && !protectedLine.has(baseLine + i)) group.push(i++);
    groups.push(group);
    for (const n of mode === "compact" ? group : group.slice(1)) removed.add(n);
  }
  const render = () => lines.map((line, i) => removed.has(i) ? "" : line.text + line.ending).join("");
  if (mode === "compact") return render();
  // Never trust parser equivalence for arbitrarily large selections: repeated
  // blank lines are collapsed only when even that preserves the syntax tree.
  const originalShape = signature(text);
  if (signature(render()) !== originalShape) removed.clear();
  if (text.length > 100_000 || groups.length > 48) return render();
  for (const group of groups) {
    const first = group[0];
    if (protectedLine.has(baseLine + first) || structural(lines[first - 1]) || structural(lines[group[group.length - 1] + 1])) continue;
    removed.add(first);
    if (signature(render()) !== originalShape) removed.delete(first);
  }
  return render();
}

/** Compress only copied text; the editor document itself is never changed. */
export function compactMarkdown(text: string, mode: SourceCopyMode): string {
  return mode === "original" ? text : compress(text, mode, protectedLines(text));
}

/** Assemble selected bytes from the document, retaining full-document block context. */
export function selectedSource(state: EditorState, markdown: boolean, mode: SourceCopyMode = "original"): string | null {
  const ranges = selectedRanges(state);
  if (!ranges.length) return null;
  if (!markdown || mode === "original") return ranges.map((range) => state.sliceDoc(range.from, range.to)).join(state.lineBreak);
  const protectedLine = protectedLines(state.doc.toString());
  return ranges.map((range) => compress(state.sliceDoc(range.from, range.to), mode, protectedLine, state.doc.lineAt(range.from).number - 1)).join(state.lineBreak);
}

export function selectedRanges(state: EditorState): readonly SelectionRange[] {
  return state.selection.ranges.filter((range) => !range.empty);
}
