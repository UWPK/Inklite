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
  const parts: Node[] = [];
  let cursor = 0;
  for (const match of value.matchAll(fallback)) {
    const [whole, bold, label, url] = match;
    if (bold && raw !== value && !raw.includes(whole)) continue;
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
