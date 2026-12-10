import { HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import "./source-mode.css";

const highlight = HighlightStyle.define([
  { tag: tags.heading, class: "source-heading" },
  { tag: tags.strong, class: "source-strong" },
  { tag: tags.emphasis, class: "source-emphasis" },
  { tag: tags.strikethrough, class: "source-strike" },
  { tag: [tags.link, tags.url], class: "source-link" },
  { tag: tags.monospace, class: "source-code" },
  { tag: tags.quote, class: "source-quote" },
  { tag: [tags.processingInstruction, tags.meta, tags.contentSeparator], class: "source-marker" },
  { tag: [tags.keyword, tags.bool, tags.number], class: "source-keyword" },
  { tag: tags.string, class: "source-string" },
  { tag: tags.comment, class: "source-comment" },
]);

const codeLine = Decoration.line({ class: "source-fenced-line" });
const mathLine = Decoration.line({ class: "source-math-line" });
const inlineMath = Decoration.mark({ class: "source-math" });
const headings = Array.from({ length: 6 }, (_, i) => Decoration.line({ class: `source-heading-line source-heading-line-${i + 1}` }));

function decorate(view: EditorView, mathLines: Set<number>): DecorationSet {
  const ranges: Array<ReturnType<typeof codeLine.range>> = [];
  const seen = new Set<string>();
  const tree = syntaxTree(view.state);
  for (const visible of view.visibleRanges) {
    const firstLine = view.state.doc.lineAt(visible.from).number;
    const lastLine = view.state.doc.lineAt(visible.to).number;
    for (let n = firstLine; n <= lastLine; n++) {
      const line = view.state.doc.line(n);
      if (mathLines.has(n)) {
        if (!seen.has(`math:${line.from}`)) { seen.add(`math:${line.from}`); ranges.push(mathLine.range(line.from)); }
        continue;
      }
      for (const match of line.text.matchAll(/(?<!\\)\$(?!\$)[^$\r\n]+(?<!\\)\$|\\\([^\r\n]*?\\\)/g)) {
        const from = line.from + match.index!;
        if (from < visible.from || from >= visible.to || seen.has(`inline:${from}`)) continue;
        let node = tree.resolveInner(from, 1);
        let code = false;
        while (node) {
          if (/Code/.test(node.name)) { code = true; break; }
          if (!node.parent) break;
          node = node.parent;
        }
        if (!code) { seen.add(`inline:${from}`); ranges.push(inlineMath.range(from, from + match[0].length)); }
      }
    }
    tree.iterate({
      from: visible.from, to: visible.to,
      enter(node) {
        if (node.name === "FencedCode" || node.name === "CodeBlock") {
          const start = view.state.doc.lineAt(Math.max(node.from, visible.from)).number;
          const end = view.state.doc.lineAt(Math.min(node.to, visible.to)).number;
          for (let line = start; line <= end; line++) {
            const from = view.state.doc.line(line).from;
            const key = `code:${from}`;
            if (!seen.has(key)) { seen.add(key); ranges.push(codeLine.range(from)); }
          }
          return false;
        }
        const match = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name);
        if (match) {
          const from = view.state.doc.lineAt(node.from).from;
          const key = `heading:${from}`;
          if (!seen.has(key)) { seen.add(key); ranges.push(headings[Number(match[1]) - 1].range(from)); }
        }
      },
    });
  }
  return Decoration.set(ranges, true);
}

function findMathLines(view: EditorView): Set<number> {
  const result = new Set<number>();
  const text = view.state.doc.toString();
  if (!text.includes("$$") && !text.includes("\\[")) return result;
  let math: "dollar" | "bracket" | undefined;
  let fence: string | undefined;
  for (let n = 1; n <= view.state.doc.lines; n++) {
    const text = view.state.doc.line(n).text.replace(/^\s*(?:(?:>\s*)|(?:[-+*]\s+)|(?:\d+[.)]\s+))*/, "");
    const code = /^(`{3,}|~{3,})/.exec(text);
    if (!math && code) {
      if (!fence) fence = code[1];
      else if (code[1][0] === fence[0] && code[1].length >= fence.length) fence = undefined;
      continue;
    }
    if (fence) continue;
    if (math) {
      result.add(n);
      if ((math === "dollar" && /(?<!\\)\$\$\s*$/.test(text)) || (math === "bracket" && /(?<!\\)\\\]\s*$/.test(text))) math = undefined;
    } else if (/^\$\$/.test(text) || /^\\\[/.test(text)) {
      result.add(n);
      if (/^\$\$/.test(text) && !/\$\$.+\$\$\s*$/.test(text)) math = "dollar";
      else if (/^\\\[/.test(text) && !/\\\[.*\\\]\s*$/.test(text)) math = "bracket";
    }
  }
  return result;
}

const lineDecorations = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  mathLines: Set<number>;
  constructor(view: EditorView) {
    this.mathLines = findMathLines(view);
    this.decorations = decorate(view, this.mathLines);
  }
  update(update: ViewUpdate) {
    if (update.docChanged) this.mathLines = findMathLines(update.view);
    if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) this.decorations = decorate(update.view, this.mathLines);
  }
}, { decorations: (plugin) => plugin.decorations });
export const sourcePresentation = [syntaxHighlighting(highlight), lineDecorations];
