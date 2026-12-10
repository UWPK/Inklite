import type { Node as ProseNode } from "@milkdown/kit/prose/model";

// shortcut: only single-line plain paragraphs, full parsing handles all other Markdown.
export function plainTailRefresh(before: string, after: string, doc: ProseNode): string[] | null {
  if (/\r(?!\n)/.test(before) || /\r(?!\n)/.test(after)) return null;
  before = before.replace(/\r\n/g, "\n");
  after = after.replace(/\r\n/g, "\n");
  const last = doc.lastChild;
  if (!last || last.type.name !== "paragraph" || last.childCount !== 1) return null;
  const text = last.firstChild;
  if (!text?.isText || text.marks.length) return null;

  const end = before.endsWith("\n") ? before.length - 1 : before.length;
  const start = before.lastIndexOf("\n", end - 1) + 1;
  if (start > 0 && (start < 2 || before[start - 2] !== "\n")) return null;
  const oldLine = before.slice(start, end);
  const plain = /^[\p{L}\p{N}](?:[\p{L}\p{N} ，。！？；：、’“”「」『』（）【】《》…—-]*[\p{L}\p{N}，。！？；：、’“”「」『』（）【】《》…—-])?$/u;
  if (!plain.test(oldLine) || text.text !== oldLine) return null;
  if (!after.startsWith(before.slice(0, start))) return null;

  const tail = after.slice(start).replace(/\n$/, "");
  const lines = tail.split("\n\n");
  if (lines.length > 2 || lines.some((line) => !plain.test(line))) return null;
  return lines;
}
