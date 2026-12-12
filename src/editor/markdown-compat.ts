import type { Node as MdNode } from "@milkdown/kit/transformer";
import { $remark } from "@milkdown/kit/utils";

type Node = MdNode & { children?: Node[]; value?: string; url?: string };

// CommonMark leaves **标签：**正文 literal. Some chat clients also escape
// one or both opening delimiters of Windows file references.
const fallback = /(?<![*!])\*\*([^\s*][^*\r\n]*?[：，。！？；）》】”])\*\*(?=[\p{L}\p{N}])|(?<!!)\[([^[\]\r\n]+)\]\((\/?[A-Za-z]:\/[^()\r\n]+)\)/gu;

function recoverText(node: Node, source: string): Node[] {
  const value = node.value;
  if (typeof value !== "string" || (!value.includes("**") && !value.includes("]("))) return [node];
  const raw = source.slice(node.position?.start.offset, node.position?.end.offset);
  // Match each marker at its own position. The same label can appear both
  // formatted and as literal text in a single Markdown text node.
  const escapedStars = new Set<number>();
  if (raw.includes("\\*")) {
    let removed = 0;
    const decoded = raw.replace(/\\([!-/:-@[-`{-~])/g, (_pair, char: string, offset: number) => {
      if (char === "*") escapedStars.add(offset - removed);
      removed++;
      return char;
    });
    if (decoded !== value) return [node];
  }
  const parts: Node[] = [];
  let cursor = 0;
  for (const match of value.matchAll(fallback)) {
    const [whole, bold, label, url] = match;
    if (bold && (escapedStars.has(match.index) || escapedStars.has(match.index + 1)
      || escapedStars.has(match.index + whole.length - 2) || escapedStars.has(match.index + whole.length - 1))) continue;
    if (url && !raw.includes("\\[") && !raw.includes("]\\(")) continue;
    if (match.index > cursor) parts.push({ type: "text", value: value.slice(cursor, match.index) });
    const children = [{ type: "text", value: bold || label }];
    parts.push(bold ? { type: "strong", children } : { type: "link", url, children });
    cursor = match.index + whole.length;
  }
  if (!cursor) return [node];
  if (cursor < value.length) parts.push({ type: "text", value: value.slice(cursor) });
  return parts;
}

export const markdownCompat = $remark("deskMarkdownCompat", () => () => (tree: Node, file: { value: unknown }) => {
  const source = String(file.value);
  if (!source.includes("**") && !source.includes("\\[") && !source.includes("]\\(")) return;
  function visit(parent: Node) {
    if (!parent.children) return;
    if (["link", "linkReference", "strong", "code", "inlineCode", "html"].includes(parent.type)) return;
    parent.children = parent.children.flatMap((child: Node) => {
      if (child.type === "text") return recoverText(child, source);
      visit(child);
      return [child];
    });
  }
  visit(tree);
});
