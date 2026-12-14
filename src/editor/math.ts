import { Editor, editorViewCtx, parserCtx } from "@milkdown/kit/core";
import { $nodeSchema, $prose, $remark, $view } from "@milkdown/kit/utils";
import { Plugin, Selection } from "@milkdown/kit/prose/state";
import { closeHistory } from "@milkdown/kit/prose/history";
import { GapCursor } from "@milkdown/kit/prose/gapcursor";
import { FormulaAssist } from "./math-assist";
import type { Node as PMNode } from "@milkdown/kit/prose/model";
import type { Node as MdNode } from "@milkdown/kit/transformer";
import type { EditorView } from "@milkdown/kit/prose/view";
import remarkMath from "remark-math";
import { remarkLatexBrackets } from "./latex-brackets";
import katex from "katex";
import "katex/contrib/mhchem";
import "katex/dist/katex.min.css";
import "./rich.css";

const remark = $remark("deskMath", () => remarkMath);
const latexBrackets = $remark("deskLatexBrackets", () => remarkLatexBrackets);
// A dollar amount followed by another amount is prose, even when remark-math
// interprets the two dollar signs as math delimiters.
const currency = $remark("deskMathCurrency", () => () => (tree: MdNode) => {
  const visit = (node: MdNode) => {
    const parent = node as MdNode & { children?: MdNode[] };
    if (!Array.isArray(parent.children)) return;
    for (let i = 0; i < parent.children.length; i++) {
      const child = parent.children[i] as MdNode & { value?: string };
      const next = parent.children[i + 1] as (MdNode & { value?: string }) | undefined;
      if (child.type === "inlineMath" && !(child.data && "latexBrackets" in child.data) && typeof child.value === "string" && /^\d[\d,.]*(?:\s|$)/.test(child.value)
        && next?.type === "text" && typeof next.value === "string" && /^\d/.test(next.value)) {
        const text: MdNode & { value: string } = { ...child, type: "text", value: `$${child.value}$` };
        parent.children[i] = text;
      } else visit(child);
    }
  };
  visit(tree);
});

function mathSchema(name: "inline_math" | "block_math", display: boolean) {
  const mdType = display ? "math" : "inlineMath";
  return $nodeSchema(name, () => ({
    group: display ? "block" : "inline",
    inline: !display,
    atom: true,
    attrs: { value: { default: "" } },
    parseDOM: [{ tag: display ? "div[data-math]" : "span[data-math]", getAttrs: (dom) => ({ value: (dom as HTMLElement).getAttribute("data-math") ?? "" }) }],
    toDOM: (node) => [display ? "div" : "span", { "data-math": node.attrs.value }, node.attrs.value],
    parseMarkdown: {
      match: (node) => node.type === mdType,
      runner: (state, node, type) => { state.addNode(type, { value: node.value ?? "" }); },
    },
    toMarkdown: {
      match: (node) => node.type.name === name,
      runner: (state, node) => { state.addNode(mdType, undefined, node.attrs.value as string); },
    },
  }));
}

const inline = mathSchema("inline_math", false);
const block = mathSchema("block_math", true);

type MathEdit = { flush(close: boolean): void };
const activeEdits = new WeakMap<EditorView, Set<MathEdit>>();

/** Persist open formulas; close them only when leaving the current document. */
export function flushMath(editor: Editor, options: { close?: boolean } = {}): void {
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    for (const edit of [...(activeEdits.get(view) ?? [])]) edit.flush(options.close === true);
  });
}

function openMathAt(view: EditorView, target: PMNode): void {
  let pos: number | undefined;
  view.state.doc.descendants((node, at) => {
    if (node === target) { pos = at; return false; }
    return pos === undefined;
  });
  if (pos !== undefined) view.nodeDOM(pos)?.dispatchEvent(new Event("desk-open-math"));
}

function makeView(display: boolean, parse: (markdown: string) => PMNode) {
  return (node: PMNode, view: EditorView, getPos: () => number | undefined) => {
    let current = node;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let composing = false;
    let firstChange = true;
    let editTime = 0;
    const dom: HTMLElement = document.createElement(display ? "div" : "span");
    dom.className = `desk-math ${display ? "desk-math-block" : "desk-math-inline"}`;
    dom.contentEditable = "false";
    const preview = document.createElement("span");
    preview.className = "desk-math-preview";
    const input = document.createElement("textarea");
    input.className = "desk-math-input";
    input.setAttribute("aria-label", "LaTeX 公式");
    input.hidden = true;
    if (!display) input.rows = 1;
    const field = document.createElement(display ? "div" : "span");
    field.className = "desk-math-field";
    const overlay = document.createElement("pre");
    overlay.className = "desk-math-overlay";
    overlay.setAttribute("aria-hidden", "true");
    field.append(overlay, input);
    const assist = new FormulaAssist(input, overlay, display);
    const actions = document.createElement(display ? "div" : "span");
    actions.className = "desk-math-actions";
    actions.hidden = true;
    const button = (label: string) => {
      const control = document.createElement("button");
      control.type = "button";
      control.className = "desk-math-action";
      control.textContent = label;
      control.addEventListener("pointerdown", (event) => event.preventDefault());
      actions.append(control);
      return control;
    };
    const select = button("选中公式");
    const box = button("加框");
    const remove = button("删除公式");
    remove.classList.add("desk-math-remove");
    remove.hidden = true;
    dom.append(preview, field);
    if (display) dom.append(actions);
    let renderedValue: string | undefined;
    const render = (value: string) => {
      if (value === renderedValue) return;
      renderedValue = value;
      const empty = !value.trim();
      preview.toggleAttribute("data-empty", empty);
      if (empty) preview.textContent = "输入公式";
      else katex.render(value, preview, { displayMode: display, throwOnError: false, trust: false });
    };
    const edits = activeEdits.get(view) ?? new Set<MathEdit>();
    activeEdits.set(view, edits);
    const cleanValue = () => display ? input.value : input.value.replace(/[\r\n]+/g, " ");
    const sync = () => {
      if (input.hidden) return;
      const value = cleanValue();
      if (value === current.attrs.value) return;
      const pos = getPos();
      if (pos === undefined || view.state.doc.nodeAt(pos)?.type !== current.type) return;
      let tr = view.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, value }).setTime(editTime);
      if (firstChange) tr = closeHistory(tr);
      firstChange = false;
      view.dispatch(tr);
    };
    const endEditing = () => {
      clearTimeout(timer);
      input.hidden = true;
      actions.hidden = true;
      remove.hidden = true;
      dom.classList.remove("editing");
      edits.delete(edit);
    };
    const edit: MathEdit = { flush(close) {
      if (input.hidden) return;
      sync();
      if (!close) return;
      endEditing();
      if (!firstChange) view.dispatch(closeHistory(view.state.tr));
      render(current.attrs.value as string);
    } };
    const removeFormula = (direction: -1 | 1): boolean => {
      const pos = getPos();
      const { doc, tr } = view.state;
      if (pos === undefined || doc.nodeAt(pos) !== current) return false;
      tr.delete(pos, pos + current.nodeSize).setTime(editTime);
      if (!tr.docChanged) return false;
      tr.setSelection(Selection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size)), direction));
      // Group a clear-and-delete with the formula edit, then separate later typing.
      endEditing();
      view.dispatch(firstChange ? closeHistory(tr) : tr);
      view.dispatch(closeHistory(view.state.tr));
      view.focus();
      return true;
    };
    const open = () => {
      if (!input.hidden) return;
      input.value = current.attrs.value as string;
      input.hidden = false;
      actions.hidden = false;
      remove.hidden = false;
      dom.classList.add("editing");
      assist.reset();
      firstChange = true;
      editTime = Date.now();
      edits.add(edit);
      input.focus({ preventScroll: true });
    };
    dom.addEventListener("desk-open-math", open);
    if (!display) preview.title = "双击编辑行内公式";
    preview.addEventListener(display ? "click" : "dblclick", open);
    select.addEventListener("click", () => { input.focus(); input.select(); });
    box.addEventListener("click", () => { assist.box(); onInput(); input.focus(); });
    remove.addEventListener("click", () => removeFormula(-1));
    input.addEventListener("compositionstart", () => { composing = true; });
    input.addEventListener("compositionend", () => {
      composing = false;
      if (!display) input.value = cleanValue();
      onInput();
    });
    input.addEventListener("beforeinput", (event) => {
      if (composing || event.isComposing) return;
      if (!input.value && (event.inputType === "deleteContentBackward" || event.inputType === "deleteContentForward")) {
        if (removeFormula(event.inputType === "deleteContentBackward" ? -1 : 1)) event.preventDefault();
      } else if (!display && (event.inputType === "insertLineBreak" || event.inputType === "insertParagraph")) {
        event.preventDefault();
      }
    });
    const onInput = (event?: Event) => {
      if (!display && !composing && /[\r\n]/.test(input.value)) input.value = cleanValue();
      assist.inputChanged(!composing && event instanceof InputEvent && !event.isComposing ? event : undefined);
      if (!composing) sync();
      clearTimeout(timer);
      if (display) timer = setTimeout(() => render(cleanValue()), 120);
    };
    input.addEventListener("input", onInput);
    input.addEventListener("paste", (event) => {
      if (composing) return;
      const text = event.clipboardData?.getData("text/plain").trim();
      if (!text) return;
      const wrapped = display
        ? (text.startsWith("$$") && text.endsWith("$$")) || (text.startsWith("\\[") && text.endsWith("\\]"))
        : (text.startsWith("$") && text.endsWith("$")) || (text.startsWith("\\(") && text.endsWith("\\)"));
      if (!wrapped) return;
      let doc: PMNode;
      try { doc = parse(text); } catch { return; }
      if (doc.childCount !== 1) return;
      const first = doc.firstChild!;
      const formula = display ? first : first.type.name === "paragraph" && first.childCount === 1 ? first.firstChild : null;
      if (formula?.type !== current.type) return;
      event.preventDefault();
      input.setRangeText(formula.attrs.value as string, input.selectionStart, input.selectionEnd, "end");
      onInput();
    });
    dom.addEventListener("keydown", (event) => {
      if (event.isComposing || composing) return;
      if (event.target === input && !input.value && (event.key === "Backspace" || event.key === "Delete")) {
        if (removeFormula(event.key === "Backspace" ? -1 : 1)) {
          event.preventDefault();
          event.stopPropagation();
        }
      } else if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
        event.preventDefault();
        edit.flush(true);
        view.focus();
      } else if (event.target === input) {
        const boxed = (event.ctrlKey || event.metaKey) && !event.altKey && event.shiftKey && event.key.toLowerCase() === "b";
        if (boxed) assist.box();
        const result = boxed ? "edited" : assist.keydown(event);
        if (result) {
          event.preventDefault();
          event.stopPropagation();
          if (result === "edited") onInput();
          if (result === "exit") {
            const pos = getPos();
            edit.flush(true);
            if (pos !== undefined) {
              const after = view.state.doc.resolve(pos + current.nodeSize);
              const selection = display && after.depth === 0 && !after.nodeAfter
                ? new GapCursor(after) : Selection.near(after, 1);
              view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
            }
            view.focus();
          }
        } else if (!display && event.key === "Enter") event.preventDefault();
      }
    }, true);
    dom.addEventListener("focusout", (event) => {
      if (!(event.relatedTarget instanceof Node) || !dom.contains(event.relatedTarget)) edit.flush(true);
    });
    render(current.attrs.value as string);
    return {
      dom,
      // Let ProseMirror track intervening clicks so repeated returns to text do not count as a triple click.
      stopEvent: (event: Event) => display || !input.hidden || event.type !== "mousedown",
      ignoreMutation: () => true,
      destroy() { clearTimeout(timer); edits.delete(edit); },
      update(next: PMNode) {
        if (next.type !== current.type) return false;
        current = next;
        if (!input.hidden && !composing && cleanValue() !== next.attrs.value) {
          input.value = next.attrs.value as string;
          assist.reset();
          render(input.value);
        } else if (input.hidden) render(next.attrs.value as string);
        return true;
      },
    };
  };
}

const mathInput = $prose(() => new Plugin({
  props: {
    handleTextInput(view, from, to, text) {
      if (view.composing || text !== "$" || from !== to) return false;
      const $from = view.state.doc.resolve(from);
      if ($from.parent.type.spec.code) return false;
      const before = $from.parent.textBetween(0, $from.parentOffset, "\n", "\ufffc");
      const match = /(?:^|[^\\$])\$([^\s$\ufffc](?:[^$\ufffc]*[^\s$\ufffc])?)$/.exec(before);
      if (!match) return false;
      const value = match[1];
      if (/^\d[\d,.]*\s/.test(value)) return false;
      const start = from - value.length - 1;
      view.dispatch(view.state.tr.replaceWith(start, to, view.state.schema.nodes.inline_math.create({ value })));
      return true;
    },
    handleKeyDown(view, event) {
      if (view.composing || event.isComposing || !view.state.selection.empty
        || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
      const { $from } = view.state.selection;
      if ($from.parent.type.name !== "paragraph" || $from.marks().some((mark) => mark.type.spec.code)) return false;
      const before = $from.parent.textBetween(0, $from.parentOffset, "\n", "\ufffc");
      const display = event.key === "Enter" && $from.parent.textContent === "$$"
        || event.key === "Tab" && before.trim() === "dm" && $from.parent.textContent.trim() === "dm";
      const inline = event.key === "Tab" && /(?:^|[^\w\\\ufffc])mk$/.test(before);
      if (!display && !inline) return false;
      const from = display ? $from.before() : $from.pos - 2;
      const to = display ? $from.after() : $from.pos;
      const type = display ? view.state.schema.nodes.block_math : view.state.schema.nodes.inline_math;
      if (inline && !$from.parent.canReplaceWith($from.index(), $from.index(), type)) return false;
      const mathNode = type.create({ value: "" });
      const tr = view.state.tr.replaceWith(from, to, mathNode);
      if (!tr.docChanged) return false;
      view.dispatch(tr);
      openMathAt(view, mathNode);
      return true;
    },
  },
}));

export const math = [remark, latexBrackets, currency, inline, block, mathInput, $view(inline.node, (ctx) => makeView(false, (text) => ctx.get(parserCtx)(text))), $view(block.node, (ctx) => makeView(true, (text) => ctx.get(parserCtx)(text)))].flat();

export function insertMath(editor: Editor, display: boolean): void {
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const { doc, selection, schema } = view.state;
    let unsupported = false;
    if (!selection.empty) {
      doc.nodesBetween(selection.from, selection.to, (node) => {
        if (node.isLeaf && !node.isText && node.type.name !== "hardbreak") unsupported = true;
      });
    }
    if (unsupported) return;
    const text = selection.empty ? "" : doc.textBetween(selection.from, selection.to, "\n", (node) => node.type.name === "hardbreak" ? "\n" : "");
    const value = display ? text : text.replace(/[\r\n]+/g, " ");
    const type = schema.nodes[display ? "block_math" : "inline_math"];
    const mathNode = type.create({ value });
    const tr = view.state.tr.replaceSelectionWith(mathNode).scrollIntoView();
    let inserted = false;
    tr.doc.descendants((node) => { if (node === mathNode) inserted = true; return !inserted; });
    if (!inserted) return;
    view.dispatch(tr);
    openMathAt(view, mathNode);
  });
}