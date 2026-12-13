import { codeBlockSchema } from "@milkdown/kit/preset/commonmark";
import { $prose, $view } from "@milkdown/kit/utils";
import { diagramPreview } from "./mermaid";
import { Plugin, PluginKey, TextSelection } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import type { Node as PMNode } from "@milkdown/kit/prose/model";
import type { EditorView } from "@milkdown/kit/prose/view";
import { sanitizeHtml } from "../sanitize";
import { openContextMenu } from "../ui/contextmenu";

const languageLabels = new Map([
  ["", "纯文本"],
  ["javascript", "JavaScript"],
  ["typescript", "TypeScript"],
  ["python", "Python"],
  ["rust", "Rust"],
  ["bash", "Shell"],
  ["json", "JSON"],
  ["css", "CSS"],
  ["xml", "HTML / XML"],
  ["sql", "SQL"],
  ["yaml", "YAML"],
  ["mermaid", "Mermaid"],
]);

const languages = {
  javascript: () => import("highlight.js/lib/languages/javascript"),
  typescript: () => import("highlight.js/lib/languages/typescript"),
  python: () => import("highlight.js/lib/languages/python"),
  rust: () => import("highlight.js/lib/languages/rust"),
  bash: () => import("highlight.js/lib/languages/bash"),
  json: () => import("highlight.js/lib/languages/json"),
  css: () => import("highlight.js/lib/languages/css"),
  xml: () => import("highlight.js/lib/languages/xml"),
  sql: () => import("highlight.js/lib/languages/sql"),
  yaml: () => import("highlight.js/lib/languages/yaml"),
} as const;
type Language = keyof typeof languages;
const aliases: Record<string, Language> = { js: "javascript", ts: "typescript", py: "python", rs: "rust", sh: "bash", shell: "bash", html: "xml", yml: "yaml" };
const canonical = (name: string): Language | undefined => {
  const lower = name.toLowerCase();
  return aliases[lower] ?? (Object.prototype.hasOwnProperty.call(languages, lower) ? lower as Language : undefined);
};
const pending = new Map<Language, Promise<void>>();
let highlighter: typeof import("highlight.js/lib/core").default | undefined;
function loadLanguage(language: Language): Promise<void> {
  let promise = pending.get(language);
  if (!promise) {
    promise = Promise.all([import("highlight.js/lib/core"), languages[language]()]).then(([core, syntax]) => {
      highlighter = core.default;
      if (!highlighter.getLanguage(language)) highlighter.registerLanguage(language, syntax.default);
    });
    pending.set(language, promise);
  }
  return promise;
}

const highlightKey = new PluginKey("desk-code-highlight");
const cache = new WeakMap<PMNode, Array<{ from: number; to: number; className: string }>>();
function highlighted(node: PMNode, language: Language) {
  const cached = cache.get(node);
  if (cached) return cached;
  const ranges: Array<{ from: number; to: number; className: string }> = [];
  const html = highlighter!.highlight(node.textContent, { language, ignoreIllegals: true }).value;
  const body = new DOMParser().parseFromString(sanitizeHtml(html), "text/html").body;
  let offset = 0;
  const walk = (el: Node) => {
    if (el.nodeType === Node.TEXT_NODE) { offset += el.textContent?.length ?? 0; return; }
    const start = offset;
    el.childNodes.forEach(walk);
    if (el instanceof HTMLElement && el.className && start < offset) ranges.push({ from: start, to: offset, className: el.className });
  };
  body.childNodes.forEach(walk);
  cache.set(node, ranges);
  return ranges;
}

const highlighting = $prose(() => new Plugin({
  key: highlightKey,
  props: {
    decorations(state) {
      const decorations: Decoration[] = [];
      state.doc.descendants((node, pos) => {
        if (node.type.name !== "code_block") return;
        const language = canonical(node.attrs.language as string);
        if (language && highlighter?.getLanguage(language)) {
          for (const range of highlighted(node, language)) decorations.push(Decoration.inline(pos + 1 + range.from, pos + 1 + range.to, { class: range.className }));
        }
        return false;
      });
      return DecorationSet.create(state.doc, decorations);
    },
  },
  view(view) {
    let destroyed = false;
    const subscribed = new Set<Language>();
    const request = () => {
      const needed = new Set<Language>();
      view.state.doc.descendants((node) => {
        if (node.type.name === "code_block") {
          const lang = canonical(node.attrs.language as string);
          if (lang && !highlighter?.getLanguage(lang) && !subscribed.has(lang)) needed.add(lang);
          return false;
        }
        return true;
      });
      for (const lang of needed) {
        subscribed.add(lang);
        void loadLanguage(lang).then(() => {
          if (!destroyed) view.dispatch(view.state.tr.setMeta(highlightKey, true));
        }).catch(() => { pending.delete(lang); subscribed.delete(lang); });
      }
    };
    request();
    return { update: request, destroy() { destroyed = true; } };
  },
}));

const codeView = $view(codeBlockSchema.node, () => (initial: PMNode, view: EditorView, getPos: () => number | undefined) => {
  let node = initial;
  const dom = document.createElement("div"); dom.className = "desk-code-block";
  const controls = document.createElement("div"); controls.className = "desk-code-controls"; controls.contentEditable = "false";
  const languageButton = document.createElement("button");
  languageButton.type = "button";
  languageButton.className = "desk-code-language";
  languageButton.setAttribute("aria-haspopup", "menu");
  languageButton.setAttribute("aria-expanded", "false");

  const syncLanguage = () => {
    const language = node.attrs.language as string;
    const label = languageLabels.get(language) ?? language;
    languageButton.textContent = label;
    languageButton.setAttribute("aria-label", `代码语言：${label}`);
  };
  const setLanguage = (language: string) => {
    const pos = getPos();
    if (pos === undefined || view.state.doc.nodeAt(pos) !== node) return;
    if (language !== node.attrs.language) {
      view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, language }));
    }
    view.focus();
  };

  let closeLanguageMenu: (() => void) | undefined;
  languageButton.addEventListener("click", () => {
    if (closeLanguageMenu) {
      closeLanguageMenu();
      languageButton.focus({ preventScroll: true });
      return;
    }
    const language = node.attrs.language as string;
    const choices = Array.from(languageLabels);
    if (!languageLabels.has(language)) choices.push([language, language]);
    const rect = languageButton.getBoundingClientRect();
    languageButton.setAttribute("aria-expanded", "true");
    closeLanguageMenu = openContextMenu({
      x: rect.left,
      y: rect.bottom + 4,
      trigger: languageButton,
      entries: choices.map(([value, label]) => ({ label, onSelect: () => setLanguage(value) })),
      onClose() {
        closeLanguageMenu = undefined;
        languageButton.setAttribute("aria-expanded", "false");
      },
    });
  });
  const copy = document.createElement("button"); copy.type = "button"; copy.textContent = "复制"; copy.setAttribute("aria-label", "复制代码");
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  copy.addEventListener("click", () => {
    if (!navigator.clipboard?.writeText) { copy.textContent = "复制失败"; return; }
    void navigator.clipboard.writeText(node.textContent).then(() => {
      copy.textContent = "✓"; clearTimeout(copyTimer); copyTimer = setTimeout(() => { copy.textContent = "复制"; }, 1600);
    }).catch(() => { copy.textContent = "复制失败"; });
  });
  controls.append(languageButton, copy);
  const pre = document.createElement("pre");
  const contentDOM = document.createElement("code"); pre.append(contentDOM); dom.append(controls, pre);
  let diagram: ReturnType<typeof diagramPreview> | undefined;
  const syncDiagram = () => {
    if (node.attrs.language?.toLowerCase() !== "mermaid") {
      diagram?.destroy();
      diagram = undefined;
      return;
    }
    diagram ??= diagramPreview(dom, pre, () => {
      const pos = getPos();
      if (pos === undefined) return;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 1)));
      view.focus();
    });
    diagram.update(node.textContent);
  };
  syncLanguage();
  syncDiagram();
  return {
    dom, contentDOM,
    stopEvent: (event: Event) => controls.contains(event.target as Node) || !!diagram?.preview.contains(event.target as Node),
    ignoreMutation: (mutation: MutationRecord | { type: "selection" }) => mutation.type !== "selection" && (controls.contains(mutation.target)
      || !!diagram?.preview.contains(mutation.target) || mutation.target === pre && mutation.type === "attributes"),
    update(next: PMNode) {
      if (next.type !== node.type) return false;
      const languageChanged = next.attrs.language !== node.attrs.language;
      node = next;
      if (languageChanged) syncLanguage();
      syncDiagram();
      return true;
    },
    destroy() {
      diagram?.destroy();
      closeLanguageMenu?.();
      clearTimeout(copyTimer);
    },
  };
});

export const codeBlocks = [codeView, highlighting].flat();
