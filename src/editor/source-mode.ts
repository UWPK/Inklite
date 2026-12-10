import { scrollCentering } from "./scroll-centering";
import { defaultKeymap, history, historyKeymap, redo, selectAll, undo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { htmlSourceStatistics, markdownSourceStatistics } from "./document-stats";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { Heading } from "../ui/outline";
import { openSearchPanel, searchKeymap } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, Prec, Transaction } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { sourcePresentation } from "./source-presentation";
import { compactMarkdown, protectedLines, selectedRanges, selectedSource, type SourceCopyMode } from "./source-copy";
import { splitFrontMatter } from "./frontmatter";
import { chineseInput, cjkSpaces, type ChineseOptions } from "./chinese-typing";

import { sourceTableKeys } from "./source-table";

const formattingKeys = [
  ["Mod-b", "bold"], ["Mod-i", "italic"],
  ["Mod-1", 1], ["Mod-2", 2], ["Mod-3", 3],
  ["Mod-4", 4], ["Mod-5", 5], ["Mod-6", 6],
] as const;

export class SourceMode {
  private readonly language = new Compartment();
  private readonly gutter = new Compartment();
  private showLineNumbers = false;
  private copyMode: SourceCopyMode = "original";
  private original = "";
  private generation = 0;
  private changed = false;
  private readonly center = scrollCentering();
  private markdown = true;
  private compositionTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly view: EditorView;
  private readonly pendingImages = new Map<object, { from: number; to: number }>();

  constructor(parent: HTMLElement, private readonly onChange: () => void, private readonly chineseOptions?: () => ChineseOptions) {
    this.view = new EditorView({ parent, state: this.state("", true) });
  }

  private state(content: string, isMarkdown: boolean): EditorState {
    return EditorState.create({
      doc: content,
      extensions: [
        EditorState.lineSeparator.of(content.includes("\r\n") && !/(?<!\r)\n/.test(content) ? "\r\n" : "\n"),
        this.language.of(isMarkdown ? markdown({ base: markdownLanguage }) : []),
        sourcePresentation,
        this.gutter.of(this.showLineNumbers ? lineNumbers() : []),
        Prec.highest(EditorView.domEventHandlers({
          copy: (event, view) => {
            if (this.copyMode === "original" || !this.markdown || !event.clipboardData) return false;
            const text = selectedSource(view.state, true, this.copyMode);
            if (text === null) return false;
            event.clipboardData.clearData();
            event.clipboardData.setData("text/plain", text);
            event.preventDefault();
            return true;
          },
        })),
        isMarkdown ? Prec.highest(EditorView.inputHandler.of((view, from, to, text) => this.typeChinese(view, from, to, text))) : [],
        isMarkdown ? EditorView.domEventHandlers({
          compositionend: (event, view) => {
            if (!this.chineseOptions) return false;
            clearTimeout(this.compositionTimer);
            const text = event.data;
            const generation = this.generation;
            this.compositionTimer = setTimeout(() => {
              if (this.generation !== generation || !text || !view.state.selection.main.empty) return;
              const end = view.state.selection.main.to;
              if (end >= text.length && view.state.sliceDoc(end - text.length, end) === text) {
                this.typeChinese(view, end - text.length, end, text, true);
              }
            }, 0);
            return false;
          },
        }) : [],
        history(),
        drawSelection(),
        highlightActiveLine(),
        EditorView.lineWrapping,
        EditorView.clipboardInputFilter.of((text, state) => text.replace(/\r\n|\r|\n/g, state.lineBreak)),
        EditorView.contentAttributes.of({ "aria-label": "Markdown 源码", spellcheck: "false" }),
        isMarkdown ? Prec.highest(keymap.of(formattingKeys.map(([key, format]) => ({
          key,
          run: () => { this.format(format); return true; },
        })))) : [],
        isMarkdown ? Prec.highest(keymap.of(sourceTableKeys)) : [],
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            this.changed = true;
            for (const range of this.pendingImages.values()) {
              range.from = update.changes.mapPos(range.from, 1);
              range.to = update.changes.mapPos(range.to, -1);
            }
            this.onChange();
          }
          if (update.selectionSet && document.body.classList.contains("desk-typewriter")) {
            update.view.requestMeasure({
              key: this.center,
              read: (view) => {
                const scroller = view.dom.closest<HTMLElement>("#editor");
                const caret = view.coordsAtPos(view.state.selection.main.head);
                if (!scroller || !caret || view.composing || !view.hasFocus) return null;
                const box = scroller.getBoundingClientRect();
                return { scroller, offset: caret.top - box.top - box.height / 2 };
              },
              write: (target) => { if (target) this.center.target(target.scroller, target.offset); },
            });
          }
        }),
      ],
    });
  }

  private typeChinese(view: EditorView, from: number, to: number, text: string, committed = false): boolean {
    const options = this.chineseOptions?.();
    if (!options || view.composing || (!options.chinesePairs && options.quoteStyle === "original" &&
        !options.writeCjkSpaces && !options.chineseMarkdown && !options.convertPunctuation)) return false;
    const { state } = view;
    const line = state.doc.lineAt(from);
    if (to > line.to || /[$`]|\\[([\]]/.test(line.text)) return false;
    for (let node = syntaxTree(state).resolveInner(from, -1); node.parent; node = node.parent) {
      if (/Code|Link|URL|HTML|Image/.test(node.name)) return false;
    }
    const rootLine = state.doc.line(1).text;
    if (/^(?:\uFEFF)?(?:---|\+\+\+)[ \t]*$/.test(rootLine)) {
      const { body } = splitFrontMatter(state.sliceDoc());
      if (from < state.doc.length - body.replace(/\r\n|\r/g, "\n").length) return false;
    }
    const before = line.text.slice(0, from - line.from);
    if (!committed && options.chineseMarkdown && from === to && /^ *》$/.test(before) && text === " ") {
      view.dispatch({ changes: { from: from - 1, insert: "> " }, selection: { anchor: from + 1 }, userEvent: "input.type" });
      return true;
    }
    const after = line.text.slice(to - line.from, to - line.from + 2);
    const change = chineseInput(before, text, after, committed ? "" : state.sliceDoc(from, to), options);
    if (!change || (committed && change.advance)) return false;
    const documentText = state.doc.toString();
    if ((documentText.includes("$$") || documentText.includes("\\[")) && protectedLines(documentText).has(line.number - 1)) return false;
    view.dispatch({ changes: { from, to, insert: change.text }, selection: { anchor: from + change.caret }, userEvent: "input.type" });
    return true;
  }

  tidy(kind: "space" | "unspace" | "blank"): void {
    if (!this.markdown) return;
    const { state } = this.view;
    const ranges = selectedRanges(state);
    if (kind === "blank") {
      // Work against the full document so selected lines inside code or YAML keep their context.
      const next = compactMarkdown(state.sliceDoc(), "safe");
      if (next !== state.sliceDoc()) this.view.dispatch({ changes: { from: 0, to: state.doc.length, insert: next }, userEvent: "input.tidy" });
      return;
    }

    const protectedLine = protectedLines(state.doc.toString());
    const changes = [];
    for (let n = 1; n <= state.doc.lines; n++) {
      if (protectedLine.has(n - 1)) continue;
      const line = state.doc.line(n);
      const parts = ranges.length ? ranges.filter(range => range.from < line.to && range.to > line.from)
        .map(range => ({ from: Math.max(line.from, range.from), to: Math.min(line.to, range.to) }))
        : [{ from: line.from, to: line.to }];
      // Ambiguous links or unmatched code delimiters keep their source intact.
      if (/[\[\]]/.test(line.text) || /`/.test(line.text.replace(/(`+)(?!`)[^`]*\1(?!`)/g, ""))) continue;
      const protectedInline = /((`+)(?!`)[^`]*\2(?!`)|\$[^$\r\n]+\$|\\\([^\r\n]*?\\\)|<[^>\r\n]*>|https?:\/\/[^\s|]+|\\.)/g;
      const inlineRanges = Array.from(line.text.matchAll(protectedInline), match => ({
        from: line.from + match.index!, to: line.from + match.index! + match[0].length,
      }));
      for (const part of parts) {
        let from = part.from;
        for (const blocked of [...inlineRanges, { from: part.to, to: part.to }]) {
          if (blocked.to <= from) continue;
          const to = Math.min(part.to, blocked.from);
          if (to > from) {
            const text = state.sliceDoc(from, to);
            const next = cjkSpaces(text, kind === "space");
            if (next !== text) changes.push({ from, to, insert: next });
          }
          from = Math.max(from, blocked.to);
          if (from >= part.to) break;
        }
      }
    }
    if (changes.length) this.view.dispatch({ changes, userEvent: "input.tidy" });
  }

  load(content: string, isMarkdown: boolean): void {
    this.generation++;
    this.pendingImages.clear();
    this.original = content;
    this.changed = false;
    this.markdown = isMarkdown;
    this.view.setState(this.state(content, isMarkdown));
  }

  replaceFromDisk(content: string): void {
    const { state } = this.view;
    const before = state.doc.toString();
    const after = content.replace(/\r\n|\r/g, "\n");
    let from = 0;
    while (from < Math.min(before.length, after.length) && before[from] === after[from]) from++;
    let to = before.length;
    let end = after.length;
    while (to > from && end > from && before[to - 1] === after[end - 1]) { to--; end--; }
    if (from !== to || from !== end) {
      this.view.dispatch({
        changes: { from, to, insert: this.view.state.toText(after.slice(from, end).replace(/\n/g, state.lineBreak)) },
        annotations: Transaction.addToHistory.of(false),
      });
    }
    this.original = content;
    this.changed = false;
  }

  read(): string {
    return this.changed ? this.view.state.sliceDoc() : this.original;
  }

  statistics() {
    const text = this.read();
    if (!this.markdown) return htmlSourceStatistics(text);
    const { state } = this.view;
    return markdownSourceStatistics(text, state.doc.toString(), ensureSyntaxTree(state, state.doc.length, 5));
  }

  headings(): Heading[] {
    const state = this.view.state;
    const headings: Heading[] = [];
    if (!this.markdown) return headings;
    ensureSyntaxTree(state, state.doc.length, 30)?.iterate({
      enter: ({ name, from, to }) => {
        const heading = /^(?:ATX|Setext)Heading([1-6])$/.exec(name);
        if (!heading) return;
        const label = state.sliceDoc(from, to).split(/\r?\n/)[0]
          .replace(/^\s*#{1,6}\s+/, "").replace(/\s+#+\s*$/, "").trim();
        headings.push({ level: Number(heading[1]), text: label, pos: from });
      },
    });
    return headings;
  }

  position(viewport = false): number {
    const scroller = this.view.dom.closest("#editor");
    if (viewport && scroller) {
      return this.view.lineBlockAtHeight(Math.max(0, scroller.getBoundingClientRect().top - this.view.documentTop + 3)).from;
    }
    return this.view.state.selection.main.head;
  }

  topLine(): number { return this.view.state.doc.lineAt(this.position(true)).number; }

  revealLine(line: number): void {
    const { state } = this.view;
    const pos = state.doc.line(Math.max(1, Math.min(line, state.doc.lines))).from;
    this.view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: 4 }) });
  }

  jump(pos: number): void {
    this.view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    this.focus();
  }

  focus(): void { this.view.focus(); }

  hasSelection(): boolean { return selectedRanges(this.view.state).length > 0; }

  undo(redoing: boolean): void { (redoing ? redo : undo)(this.view); }

  selectAll(): void {
    selectAll(this.view);
    this.focus();
  }

  find(): void { openSearchPanel(this.view); }

  configure(options: { lineNumbers?: boolean; copyMode?: SourceCopyMode }): void {
    if (options.copyMode !== undefined) this.copyMode = options.copyMode;
    if (options.lineNumbers !== undefined && options.lineNumbers !== this.showLineNumbers) {
      this.showLineNumbers = options.lineNumbers;
      this.view.dispatch({ effects: this.gutter.reconfigure(this.showLineNumbers ? lineNumbers() : []) });
    }
  }

  async copy(cut = false, mode: SourceCopyMode = this.copyMode): Promise<boolean> {
    const state = this.view.state;
    const generation = this.generation;
    const ranges = selectedRanges(state);
    if (!ranges.length) return false;
    const text = selectedSource(state, this.markdown, cut ? "original" : mode);
    if (text === null) return false;
    if (!navigator.clipboard?.writeText) throw new Error("无法访问剪贴板");
    await navigator.clipboard.writeText(text);
    if (cut) {
      if (this.generation !== generation || !this.view.state.doc.eq(state.doc) || !this.view.state.selection.eq(state.selection)) {
        throw new Error("文档或选区已变化，未执行剪切");
      }
      this.view.dispatch({ changes: ranges.map((range) => ({ from: range.from, to: range.to })), userEvent: "delete.cut" });
    }
    return true;
  }

  format(mark: "bold" | "italic" | number): void {
    if (!this.markdown || this.view.composing) return;
    const state = this.view.state;
    if (typeof mark === "number") {
      if (!Number.isInteger(mark) || mark < 1 || mark > 6) return;
      const tree = ensureSyntaxTree(state, state.doc.length, 50);
      if (!tree) return;
      const range = state.selection.main;
      const first = state.doc.lineAt(range.from).number;
      const end = range.to > range.from && state.doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to;
      const last = state.doc.lineAt(end).number;
      const body = state.doc.toString();
      const frontEnd = body.length - splitFrontMatter(body).body.length;
      const lines = [];
      for (let n = first; n <= last; n++) {
        const line = state.doc.line(n);
        if (line.from < frontEnd || (first !== last && !line.text.trim())) continue;
        let node = tree.resolveInner(line.from, 1);
        let protectedBlock = false;
        for (; node; node = node.parent!) {
          if (["FencedCode", "CodeBlock", "HTMLBlock", "BulletList", "OrderedList", "Blockquote", "Table"].includes(node.name)
            || (node.name === "Paragraph" && /^ {0,3}\$\$\s*$/m.test(state.sliceDoc(node.from, node.to)))) { protectedBlock = true; break; }
          if (!node.parent) break;
        }
        if (!protectedBlock) lines.push(line);
      }
      if (!lines.length) return;
      const chosen = "#".repeat(mark);
      const remove = lines.every((line) => new RegExp(`^ {0,3}${chosen}(?:\\s|$)`).test(line.text));
      const changes = lines.map((line) => {
        const match = /^( {0,3})(#{1,6})(?:[\t ]+|$)/.exec(line.text);
        const prefix = match?.[1] ?? "";
        return { from: line.from, to: line.from + (match?.[0].length ?? 0), insert: remove ? prefix : `${prefix}${chosen} ` };
      });
      this.view.dispatch({ changes, userEvent: "input.format" });
    } else {
      const marker = mark === "bold" ? "**" : "*";
      this.view.dispatch(state.changeByRange((range) => {
        const before = range.from >= marker.length ? state.sliceDoc(range.from - marker.length, range.from) : "";
        const after = state.sliceDoc(range.to, Math.min(state.doc.length, range.to + marker.length));
        const leftStars = marker === "*" ? (state.sliceDoc(state.doc.lineAt(range.from).from, range.from).match(/\*+$/)?.[0].length ?? 0) : 0;
        const rightStars = marker === "*" ? (state.sliceDoc(range.to, state.doc.lineAt(range.to).to).match(/^\*+/)?.[0].length ?? 0) : 0;
        const italicWrapper = marker !== "*" || (leftStars === rightStars && leftStars % 2 === 1);
        if (!range.empty && before === marker && after === marker && italicWrapper) {
          return { changes: [{ from: range.from - marker.length, to: range.from }, { from: range.to, to: range.to + marker.length }], range: EditorSelection.range(range.from - marker.length, range.to - marker.length) };
        }
        const text = state.sliceDoc(range.from, range.to);
        const insert = state.toText(`${marker}${text}${marker}`);
        return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.range(range.from + marker.length, range.from + marker.length + state.toText(text).length) };
      }));
    }
    this.focus();
  }

  lineCount(): number { return this.view.state.doc.lines; }

  insert(text: string): void {
    const normalized = text.replace(/\r\n|\r|\n/g, this.view.state.lineBreak);
    this.view.dispatch(this.view.state.replaceSelection(normalized));
    this.focus();
  }

  async insertImage(local: string, upload?: () => Promise<string>): Promise<void> {
    const markup = (src: string) => this.markdown
      ? `![](<${src.replace(/>/g, "%3E")}>)`
      : `<img src="${src.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}" alt="">`;
    const original = markup(local);
    const from = this.view.state.selection.main.from;
    this.insert(original);
    if (!upload) return;
    const token = {};
    this.pendingImages.set(token, { from, to: from + original.length });
    try {
      const remote = await upload();
      const range = this.pendingImages.get(token);
      if (range && range.from < range.to && this.view.state.sliceDoc(range.from, range.to) === original) {
        this.view.dispatch({ changes: { from: range.from, to: range.to, insert: markup(remote) } });
      }
    } finally {
      this.pendingImages.delete(token);
    }
  }

  destroy(): void {
    clearTimeout(this.compositionTimer);
    this.generation++;
    this.pendingImages.clear();
    this.center.cancel();
    this.view.destroy();
  }
}
