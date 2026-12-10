import type { DeskPreferences } from "../ui/desk-preferences";
import { $prose } from "@milkdown/kit/utils";
import { Plugin, TextSelection } from "@milkdown/kit/prose/state";
import { findWrapping } from "@milkdown/kit/prose/transform";
import type { EditorView } from "@milkdown/kit/prose/view";

export type ChineseOptions = Pick<DeskPreferences, "chinesePairs" | "quoteStyle" | "writeCjkSpaces" | "chineseMarkdown" | "convertPunctuation">;
const pairs = new Map(Object.entries({ "（": "）", "「": "」", "『": "』", "《": "》", "【": "】", "〈": "〉", "“": "”", "‘": "’" }));
const closing = new Set(pairs.values());
const punctuation = new Map(Object.entries({ "，": ",", "。": ".", "！": "!", "？": "?", "；": ";", "：": ":", "、": "," }));

export function cjkSpaces(text: string, add: boolean): string {
  return add
    ? text.replace(/(?<=\p{Script=Han})(?=[\p{Script=Latin}0-9])|(?<=[\p{Script=Latin}0-9])(?=\p{Script=Han})/gu, " ")
    : text.replace(/(?<=\p{Script=Han})[ \t]+(?=[\p{Script=Latin}0-9])|(?<=[\p{Script=Latin}0-9])[ \t]+(?=\p{Script=Han})/gu, "");
}

export function chineseInput(before: string, typed: string, after: string, selected: string, options: ChineseOptions) {
  if (!typed || /[\r\n]/.test(typed)) return;
  let text = typed;
  if (options.convertPunctuation) text = Array.from(text, c => punctuation.get(c) ?? c).join("");
  if (options.quoteStyle !== "original" && /^["'“”‘’]$/.test(text)) {
    const single = /^['‘’]$/.test(text);
    if (!(single && /[a-z]$/i.test(before))) {
      const opening = Boolean(selected) || /^[“‘]$/.test(text) || (/^["']$/.test(text) && (!before || /[\s([{「『（]/u.test(before[before.length - 1])));
      text = (options.quoteStyle === "corner" ? (single ? "『』" : "「」") : (single ? "‘’" : "“”"))[opening ? 0 : 1];
    }
  }
  if (options.chinesePairs) {
    const close = pairs.get(text);
    if (close) return { text: text + selected + close, caret: text.length + selected.length, advance: false };
    if (!selected && closing.has(text) && after.startsWith(text)) return { text: "", caret: text.length, advance: true };
  }
  if (options.writeCjkSpaces) {
    const left = Array.from(before.slice(-2)).pop() ?? "";
    const right = Array.from(after)[0] ?? "";
    text = cjkSpaces(left + text + right, true).slice(left.length, right ? -right.length : undefined);
  }
  return text === typed ? undefined : { text, caret: text.length, advance: false };
}

export const chineseTyping = (options: () => ChineseOptions, enabled: () => boolean) => $prose(() => {
  let pending: ReturnType<typeof setTimeout> | undefined;
  function apply(view: EditorView, from: number, to: number, text: string, committed = false) {
    if (!enabled() || view.composing || !text) return false;
    const opts = options();
    if (!opts.chinesePairs && opts.quoteStyle === "original" && !opts.writeCjkSpaces && !opts.chineseMarkdown && !opts.convertPunctuation) return false;
    const { state } = view;
    const pos = state.doc.resolve(from);
    if (!pos.parent.isTextblock || pos.parent.type.spec.code || state.doc.resolve(to).parent !== pos.parent ||
        pos.marks().some(mark => /(?:code|link)/.test(mark.type.name))) return false;
    const before = pos.parent.textBetween(Math.max(0, pos.parentOffset - 128), pos.parentOffset, "", "\ufffc");
    if (opts.chineseMarkdown && !committed && pos.parentOffset === before.length && /^ *》$/.test(before) && text === " " && from === to) {
      const tr = state.tr.delete(pos.start(), from);
      const range = tr.doc.resolve(pos.start()).blockRange();
      const wrapping = range && state.schema.nodes.blockquote && findWrapping(range, state.schema.nodes.blockquote);
      if (range && wrapping) { view.dispatch(tr.wrap(range, wrapping)); return true; }
    }
    const end = pos.parentOffset + to - from;
    const after = pos.parent.textBetween(end, Math.min(end + 2, pos.parent.content.size), "", "\ufffc");
    const changed = chineseInput(before, text, after, committed ? "" : state.doc.textBetween(from, to), opts);
    if (!changed || (changed.advance && committed)) return false;
    const tr = state.tr.insertText(changed.text, from, to);
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, from + changed.caret)));
    return true;
  }
  return new Plugin({
    props: {
      handleTextInput: (view, from, to, text) => apply(view, from, to, text),
      handleDOMEvents: {
        compositionend(view, event) {
          const text = event.data;
          clearTimeout(pending);
          pending = setTimeout(() => {
            const to = view.state.selection.from;
            const from = to - text.length;
            if (text && from >= 0 && view.state.selection.empty && view.state.doc.textBetween(from, to) === text) {
              apply(view, from, to, text, true);
            }
          }, 0);
          return false;
        },
      },
    },
    view() { return { destroy() { clearTimeout(pending); } }; },
  });
});
