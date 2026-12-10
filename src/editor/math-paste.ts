import { parserCtx } from "@milkdown/kit/core";
import { Slice } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { $prose, $remark } from "@milkdown/kit/utils";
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

function displayAnnotation(fragment: DocumentFragment): string | null {
  if (fragment.querySelector("table, img, pre, code, script, style, iframe")) return null;
  const displays = [...fragment.querySelectorAll(".katex-display, math[display='block']")];
  const display = displays.find((element) => !displays.some((other) => other !== element && other.contains(element)));
  if (!display || displays.some((element) => element !== display && !display.contains(element))) return null;
  if (display.classList.contains("katex-display")) {
    const child = display.firstElementChild;
    if (display.children.length !== 1 || !child?.classList.contains("katex")) return null;
    if ([...display.childNodes].some((node) => node !== child && (node.nodeType !== 3 || !!node.textContent?.trim()))) return null;
    if ([...child.children].some((node) => !node.classList.contains("katex-mathml") && !node.classList.contains("katex-html"))) return null;
    if ([...child.childNodes].some((node) => node.nodeType === 3 && !!node.textContent?.trim())) return null;
  }
  let current: globalThis.Node = display;
  while (current.parentNode && current.parentNode !== fragment) {
    const parent = current.parentNode;
    if (!(parent instanceof HTMLElement) || !["DIV", "P", "SPAN"].includes(parent.tagName)) return null;
    if ([...parent.childNodes].some((sibling) => sibling !== current && (sibling.nodeType !== 3 || !!sibling.textContent?.trim()))) return null;
    current = parent;
  }
  if (current.parentNode !== fragment || [...fragment.childNodes].some((sibling) => sibling !== current && (sibling.nodeType !== 3 || !!sibling.textContent?.trim()))) return null;
  const annotations = display.querySelectorAll('annotation[encoding="application/x-tex"]');
  if (annotations.length !== 1 || annotations[0].children.length) return null;
  const tex = annotations[0].textContent?.trim();
  if (!tex || /^\s*\$\$\s*$/m.test(tex)) return null;
  return tex;
}

// Preserve rich clipboard content unless the complete selection is a formula.
export const mathPaste = $prose((ctx) => new Plugin({
  key: new PluginKey("desk-math-html-paste"),
  props: {
    handlePaste(view, event) {
      if (view.state.selection.$from.parent.type.spec.code || !event.clipboardData) return false;
      const text = event.clipboardData.getData("text/plain");
      const html = event.clipboardData.getData("text/html");
      if (!html || event.clipboardData.getData("vscode-editor-data")) return false;
      const template = document.createElement("template");
      template.innerHTML = html;
      const elements = [...template.content.querySelectorAll("*")];
      const simple = elements.every((el) => ["DIV", "P", "BR", "SPAN"].includes(el.tagName));
      const sameText = (template.content.textContent ?? "").replace(/\s/g, "") === text.replace(/\s/g, "");
      const plain = simple && sameText && text ? ctx.get(parserCtx)(text) : null;
      const onlyFormula = plain?.childCount === 1 && plain.firstChild?.type.name === "block_math";
      const simpleUnstyled = simple && elements.every((el) => el.attributes.length === 0);
      let parsed = onlyFormula || simpleUnstyled ? plain : null;
      if (!parsed) {
        const tex = displayAnnotation(template.content);
        if (!tex) return false;
        parsed = ctx.get(parserCtx)(`$$\n${tex}\n$$`);
        if (parsed?.childCount !== 1 || parsed.firstChild?.type.name !== "block_math" || parsed.firstChild.attrs.value !== tex) return false;
      }
      let hasBlockMath = false;
      parsed.descendants((node) => { if (node.type.name === "block_math") hasBlockMath = true; });
      if (!hasBlockMath) return false;
      view.dispatch(view.state.tr.replaceSelection(Slice.maxOpen(parsed.content)).scrollIntoView());
      return true;
    },
  },
}));