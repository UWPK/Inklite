import { mermaidBody } from "./mermaid";
import { editorViewCtx, parserCtx, type Editor } from "@milkdown/kit/core";
import { DOMParser as ProseParser, Fragment, Slice } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { $prose, $remark } from "@milkdown/kit/utils";
import { isExternallyOpenable, localReference } from "../links";
import type { Node } from "@milkdown/kit/transformer";

// remark-math treats a single-line $$ expression as inline math.
export const displayDollarMath = $remark("deskDisplayDollarMath", () => () => (tree: Node, file: { value: unknown }) => {
  const source = String(file.value);
  const visit = (parent: Node & { children?: Node[] }) => {
    parent.children?.forEach((child, index) => {
      const paragraph = child as Node & { children?: Node[] };
      const only = paragraph.children?.length === 1 ? paragraph.children[0] : undefined;
      const start = only?.position?.start.offset;
      const end = only?.position?.end.offset;
      if (paragraph.type === "paragraph" && only?.type === "inlineMath" && start !== undefined && end !== undefined && /^\$\$(?!\$)[\s\S]+(?<!\$)\$\$$/.test(source.slice(start, end))) {
        parent.children![index] = { ...only, type: "math", meta: null } as Node;
      } else visit(paragraph);
    });
  };
  visit(tree);
});

// Convert only the formula subtree. Keep the surrounding paragraphs, marks
// and links in the same ProseMirror HTML parse as an ordinary rich paste.
export function restoreClipboardMarkup(fragment: DocumentFragment | HTMLElement): boolean {
  let changed = false;
  // AI clients put raw TeX and file references on spans. Import these before
  // ProseMirror flattens the visible delimiters into ordinary text.
  for (const span of fragment.querySelectorAll("span[data-math-source], span[data-prompt-link-href]")) {
    if (span.closest("pre,code,script,style,a") || span.children.length) continue;
    const tex = span.getAttribute("data-math-source")?.trim();
    const display = span.getAttribute("data-math-display");
    if (tex && (display === "true" || display === "false")) {
      if (/^\s*\$\$\s*$/m.test(tex)) continue;
      const block = display === "true" && !span.closest("td,th");
      const node = document.createElement(block ? "div" : "span");
      node.setAttribute("data-math", tex);
      span.replaceWith(node);
      changed = true;
      continue;
    }
    const href = span.getAttribute("data-prompt-link-href");
    const label = span.getAttribute("data-prompt-link-label");
    if (!href || !label || (!isExternallyOpenable(href) && !localReference(href))) continue;
    const link = document.createElement("a");
    link.setAttribute("href", href);
    link.textContent = label;
    span.replaceWith(link);
    changed = true;
  }
  for (const annotation of fragment.querySelectorAll('math annotation[encoding="application/x-tex"]')) {
    if (!fragment.contains(annotation) || annotation.closest("pre,code,script,style") || annotation.children.length) continue;
    const math = annotation.closest("math")!;
    const katex = math.closest(".katex");
    const display = katex?.closest(".katex-display");
    const root = display ?? katex ?? math;
    const tex = annotation.textContent?.trim();
    if (!tex || /^\s*\$\$\s*$/m.test(tex) || root.querySelectorAll("annotation").length !== 1) continue;
    if (display && (display.children.length !== 1 || display.firstElementChild !== katex)) continue;
    if (katex && [...katex.children].some(el => !el.matches(".katex-html,.katex-mathml"))) continue;
    const block = display || math.getAttribute("display") === "block";
    const node = document.createElement(block ? "div" : "span");
    node.setAttribute("data-math", tex);
    root.replaceWith(node);
    changed = true;
  }
  return changed;
}

function isTextWrapper(el: HTMLElement): boolean {
  const { fontWeight, fontStyle, textDecoration } = el.style;
  return !el.hasAttribute("data-pm-slice")
    && !/bold|[6-9]00/.test(fontWeight)
    && !/italic|oblique/.test(fontStyle)
    && !/underline|line-through/.test(textDecoration);
}

// Some browsers omit the bullet from text/plain when copying a rendered list.
// Only reconstruct a flat list whose entire text matches the clipboard.
function markdownList(fragment: DocumentFragment, text: string): string | null {
  if (!text.includes("**") || fragment.querySelectorAll("ul, ol").length !== 1) return null;
  const list = fragment.querySelector("ul");
  if (!list || list.querySelector("br") || !list.children.length) return null;
  const items = [...list.children];
  if (!items.every(item => item.tagName === "LI")) return null;
  const labels = items.map(item => item.textContent?.trim() ?? "");
  if (!labels.every(label => /^\*\*[^*\n]+\*\*/.test(label))) return null;
  const joined = labels.join("").replace(/\s/g, "");
  if (joined !== fragment.textContent?.replace(/\s/g, "")) return null;
  if (joined !== text.replace(/^[ \t]*[-*+•][ \t]+/gm, "").replace(/\s/g, "")) return null;
  return labels.map(label => "- " + label).join("\n");
}

export function pasteEditorText(editor: Editor, text: string, mode: "markdown" | "plain"): void {
  editor.action(ctx => {
    const view = ctx.get(editorViewCtx);
    const { state } = view;
    const normalized = text.replace(/\r\n?/g, "\n");
    if (state.selection.$from.parent.type.spec.code) {
      const language = state.selection.$from.parent.attrs.language;
      const value = mode === "markdown" && language?.toLowerCase() === "mermaid" ? mermaidBody(normalized) : normalized;
      view.dispatch(state.tr.insertText(value).scrollIntoView());
      return;
    }
    const content = mode === "markdown"
      ? ctx.get(parserCtx)(normalized).content
      : Fragment.fromArray(normalized.split("\n").map(line =>
        state.schema.nodes.paragraph.create(null, line ? state.schema.text(line) : null)));
    view.dispatch(state.tr.replaceSelection(Slice.maxOpen(content)).scrollIntoView());
  });
}

export const mathPaste = $prose((ctx) => new Plugin({
  key: new PluginKey("desk-math-html-paste"),
  props: {
    handlePaste(view, event) {
      if (!event.clipboardData) return false;
      const text = event.clipboardData.getData("text/plain");
      const parent = view.state.selection.$from.parent;
      if (parent.type.spec.code) {
        if (parent.attrs.language?.toLowerCase() !== "mermaid") return false;
        const body = mermaidBody(text);
        if (!body || body === text) return false;
        view.dispatch(view.state.tr.insertText(body).scrollIntoView());
        return true;
      }
      const html = event.clipboardData.getData("text/html");
      if (!html || event.clipboardData.getData("vscode-editor-data")) return false;
      const template = document.createElement("template");
      template.innerHTML = html;
      if (restoreClipboardMarkup(template.content)) {
        const slice = ProseParser.fromSchema(view.state.schema).parseSlice(template.content);
        view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView());
        return true;
      }
      const elements = [...template.content.querySelectorAll<HTMLElement>("*:not(meta)")];
      const simple = elements.every((el) => ["DIV", "P", "BR", "SPAN"].includes(el.tagName));
      const list = !simple && elements.every(el => ["DIV", "P", "SPAN", "UL", "LI"].includes(el.tagName) && isTextWrapper(el))
        ? markdownList(template.content, text) : null;
      const sameText = (template.content.textContent ?? "").replace(/\s/g, "") === text.replace(/\s/g, "");
      // A browser may wrap Markdown source in a styled text container.
      // Keep semantic HTML and ProseMirror's internal clipboard on the rich path.
      const markdown = /(?:^|\n)\s*(?:[-+*]|\d+[.)])\s+\S|\*\*[^*\n]+\*\*|\[[^[\]\n]+\]\\?\(|\\[\[(]/.test(text);
      const wrapper = !!list || (simple && markdown && elements.every(isTextWrapper));
      const source = list ?? (simple && sameText ? text : "");
      const plain = source ? ctx.get(parserCtx)(source) : null;
      const onlyFormula = plain?.childCount === 1 && plain.firstChild?.type.name === "block_math";
      const simpleUnstyled = simple && elements.every((el) => el.attributes.length === 0);
      const parsed = wrapper || onlyFormula || simpleUnstyled ? plain : null;
      if (!parsed) return false;
      if (!wrapper) {
        let hasBlockMath = false;
        parsed.descendants((node) => { if (node.type.name === "block_math") hasBlockMath = true; });
        if (!hasBlockMath) return false;
      }
      view.dispatch(view.state.tr.replaceSelection(Slice.maxOpen(parsed.content)).scrollIntoView());
      return true;
    },
  },
}));