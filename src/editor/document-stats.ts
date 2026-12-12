import type { ensureSyntaxTree } from "@codemirror/language";
import { parser as markdownParser } from "@lezer/markdown";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { splitFrontMatter } from "./frontmatter";
import type { DeskStatsInput } from "../ui/desk-stats";

const cellBreak = "\u001f";
const htmlBreak = /^<br\s*\/?>$/i;

// Display math uses \[...\] or a dollar fence spanning multiple lines.
function withoutDisplayMath(value: string, tree: ReturnType<typeof ensureSyntaxTree>, offset: number): string {
  if (!value.includes("\\[") && !value.includes("$$")) return value;
  const syntax = tree && tree.length >= value.length + offset ? tree : markdownParser.parse(value);
  const treeOffset = syntax === tree ? offset : 0;
  // Mask container prefixes while keeping offsets aligned with the source tree.
  const normalized = value.replace(/^[\t ]*(?:(?:>[\t ]*)|(?:[-+*][\t ]+)|(?:\d+[.)][\t ]+))*/gm,
    prefix => " ".repeat(prefix.length));
  const container = (position: number): string | null => {
    const result: string[] = [];
    for (let node = syntax.resolve(position + treeOffset, 1); node; node = node.parent!) {
      if (/^(?:FencedCode|CodeBlock|InlineCode|HTMLBlock)$/.test(node.name)) return null;
      if (node.name === "Blockquote" || node.name === "ListItem") result.push(node.name + ":" + node.from + ":" + node.to);
      if (!node.parent) break;
    }
    return result.join("/");
  };
  const mask = normalized.replace(
    /^ *(?:(\\{1,2})\[(?:(?!\\{1,2}[\[\]])[\s\S])+?\1\]|\$\$(?=[^$\r\n]*\r?\n)(?:(?!\$\$)[\s\S])*?\$\$)[\t ]*\r?$/gm,
    (formula, _slashes, start: number) => {
      const opening = formula.search(/\\\[|\$\$/);
      const closing = Math.max(formula.lastIndexOf("\\]"), formula.lastIndexOf("$$"));
      const first = container(start + opening);
      const last = container(start + closing);
      return first !== null && first === last ? formula.replace(/[^\r\n]/g, "\0") : formula;
    },
  );
  return value.replace(/[^\r\n]/g, (char, index) => mask[index] === "\0" ? " " : char);
}
function formulaText(value: string): string {
  return value.replace(/\\(?:label|ref|eqref|tag\*?)\s*\{[^{}]*\}/g, cellBreak)
    .replace(/\\begin\s*\{array\}\s*\{[^{}]*\}/g, cellBreak)
    .replace(/\\(?:begin|end)\s*\{[^{}]*\}/g, "")
    .replace(/\\[A-Za-z]+\*?|\\\\|\\[,!;:]/g, cellBreak).replace(/[{}&]/g, "");
}

function mathInMarkdown(value: string): string {
  return value.replace(
    /(?<!\\)(?:\$\$([\s\S]*?)\$\$|(\\{1,2})\[([\s\S]*?)\2\]|(\\{1,2})\((.*?)\4\)|(?<!\$)\$(?!\$)([^$\r\n]+?)(?<!\\)\$(?!\$))/g,
    (_match, block, _displaySlashes, brackets, _slashes, parens, inline) => formulaText(block ?? brackets ?? parens ?? inline ?? ""),
  );
}

export function richStatistics(doc: ProseNode, frontMatter: string): DeskStatsInput {
  let paragraphs = 0;
  function render(node: ProseNode): string {
    switch (node.type.name) {
      case "table_break":
      case "hardbreak": return "\n";
      case "inline_math":
      case "block_math": return formulaText(String(node.attrs.value ?? ""));
    }
    if (node.isText) return node.text ?? "";
    const parts: string[] = [];
    node.forEach(child => parts.push(render(child)));
    const tableRow = node.type.name === "table_row" || node.type.name === "table_header_row";
    const result = parts.join(node.isTextblock ? "" : tableRow ? cellBreak : "\n");
    if (node.isTextblock && result.trim()) paragraphs++;
    return result;
  }
  const wordText = render(doc);
  return { text: frontMatter + wordText, paragraphs, wordText };
}

const markdownSyntax = new Set([
  "HeaderMark", "QuoteMark", "ListMark", "TaskMarker", "EmphasisMark", "StrikethroughMark",
  "LinkMark", "LinkTitle", "LinkLabel", "LinkReference", "CodeMark", "CodeInfo", "HorizontalRule",
  "Image", "HTMLTag", "Comment", "ProcessingInstruction",
]);

export function markdownSourceStatistics(
  text: string,
  source: string,
  tree: ReturnType<typeof ensureSyntaxTree>,
): DeskStatsInput {
  const { body } = splitFrontMatter(source);
  const offset = source.length - body.length;
  // Retain offsets for formulas that the Markdown tree splits at blank lines.
  const prose = withoutDisplayMath(body, tree, offset);
  if (!tree || tree.length < source.length) {
    // The editor may not have parsed a large offscreen region yet.
    const wordText = mathInMarkdown(body)
      .replace(/^ {0,3}(?:`{3,}|~{3,}|\$\$).*/gm, "")
      .replace(/^\s*(?:#{1,6}\s+|>\s?|[-+*]\s+|\d+[.)]\s+)/gm, "")
      .replace(/!?\[([^\]\r\n]*)\]\([^\r\n)]*\)/g, (full, label: string) => full.startsWith("!") ? "" : label)
      .replace(/[*_`~]+/g, "");
    const trimmed = prose.trim();
    const paragraphs = trimmed ? trimmed.split(/\r?\n[\t ]*\r?\n+/).length : 0;
    return { text, paragraphs, wordText };
  }

  let paragraphs = 0;
  const chunks: string[] = [];
  let cursor = offset;
  const literalCode = (value: string) => value.replace(/[$\\]/g, c => c === "$" ? "\u0002" : "\u0003");
  tree.iterate({
    from: offset,
    enter: (node) => {
      if (node.to <= offset) return false;
      const namedBlock = node.name === "Paragraph" || node.name === "TableCell" || /^(?:ATX|Setext)Heading[1-6]$|^FencedCode$|^CodeBlock$/.test(node.name);
      if (namedBlock) {
        const value = node.name === "Paragraph"
          ? prose.slice(Math.max(0, node.from - offset), node.to - offset)
          : source.slice(node.from, node.to);
        if (value.replace(/^ {0,3}(?:```+|~~~+).*$/gm, "").trim()) paragraphs++;
      }
      const isLinkTarget = node.name === "URL" && node.node.parent?.name === "Link";
      if (!isLinkTarget && !markdownSyntax.has(node.name) && !["TableDelimiter", "Escape", "HardBreak", "Entity", "InlineCode", "CodeText", "HTMLBlock"].includes(node.name)) return;
      const start = Math.max(cursor, node.from);
      let preceding = source.slice(cursor, start);
      if (node.name === "TableDelimiter") preceding = preceding.replace(/[\t ]+$/, "");
      chunks.push(preceding);
      if (node.name === "TableDelimiter") chunks.push(cellBreak);
      if (node.name === "HardBreak" || (node.name === "HTMLTag" && htmlBreak.test(source.slice(start, node.to)))) chunks.push("\n");
      if (node.name === "Escape") {
        const escaped = source.slice(start + 1, node.to);
        chunks.push(/^[()[\]]$/.test(escaped) ? source.slice(start, node.to) : literalCode(escaped));
      }
      if (node.name === "CodeText") chunks.push(literalCode(source.slice(start, node.to)));
      if (node.name === "HTMLBlock") chunks.push(htmlSourceStatistics(source.slice(start, node.to)).wordText ?? "");
      if (node.name === "InlineCode") {
        const code = source.slice(start, node.to);
        const ticks = /^`+/.exec(code)?.[0].length ?? 0;
        chunks.push(literalCode(code.slice(ticks, -ticks)));
      }
      if (node.name === "Entity") {
        const decoder = document.createElement("textarea");
        decoder.innerHTML = source.slice(start, node.to);
        chunks.push(decoder.value);
      }
      cursor = node.to;
      if (["HeaderMark", "QuoteMark", "ListMark", "TaskMarker", "TableDelimiter"].includes(node.name)) {
        while (source[cursor] === " " || source[cursor] === "\t") cursor++;
      }
      return false;
    },
  });
  chunks.push(source.slice(cursor));
  const wordText = mathInMarkdown(chunks.join("")).replace(/\u0002/g, "$").replace(/\u0003/g, "\\");
  return { text, paragraphs, wordText };
}

export function htmlSourceStatistics(text: string): DeskStatsInput {
  const template = document.createElement("template");
  template.innerHTML = text;
  const content = template.content;
  content.querySelectorAll("script,style,title,head,template").forEach((node) => node.remove());
  const paragraphs = [...content.querySelectorAll("p,h1,h2,h3,h4,h5,h6,pre")].filter((node) => node.textContent?.trim()).length;
  content.querySelectorAll("address,article,aside,blockquote,div,h1,h2,h3,h4,h5,h6,li,p,pre,section,td,th")
    .forEach((node) => node.before("\n"));
  content.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
  return { text, paragraphs, wordText: content.textContent ?? "" };
}
