import { fillFormulaSnippet, isGreekCommand, triggeredFormulaSnippet, visualFormulaSnippet, type FormulaChange } from "./math-snippets";

interface Bracket { from: number; to: number; text: string; }
interface BracketPair { open: Bracket; close: Bracket; depth: number; }

const closing: Readonly<Record<string, string>> = {
  "(": ")", "[": "]", "{": "}", "\\{": "\\}", "\\lbrace": "\\rbrace", "\\lbrack": "\\rbrack",
  "\\langle": "\\rangle", "\\lvert": "\\rvert", "\\lVert": "\\rVert", "\\lfloor": "\\rfloor", "\\lceil": "\\rceil",
};
const closes = new Set(Object.values(closing));
const tallMath = /\\(?:frac|dfrac|int|sum|prod|bigcup|bigcap)\b/;
const matrixNames = /^(?:[bBpvV]?matrix|smallmatrix|array|align(?:ed|\*)?|gather(?:ed|\*)?|cases|split)$/;

function bracketPairs(text: string): BracketPair[] {
  const stack: Bracket[] = [];
  const pairs: BracketPair[] = [];
  for (const match of text.matchAll(/\\(?:[A-Za-z]+|.)|[{}()[\]]|%[^\n]*/g)) {
    const bracket = { from: match.index!, to: match.index! + match[0].length, text: match[0] };
    if (closing[bracket.text]) stack.push(bracket);
    else if (closes.has(bracket.text) && closing[stack[stack.length - 1]?.text ?? ""] === bracket.text) {
      const open = stack.pop()!;
      pairs.push({ open, close: bracket, depth: stack.length });
    }
  }
  return pairs;
}

function literalAt(text: string, position: number): boolean {
  const before = text.slice(0, position);
  const line = before.slice(before.lastIndexOf("\n") + 1);
  if (/(?:^|[^\\])(?:\\\\)*%/.test(line)) return true;
  const command = /\\(?:text|texttt|textrm|mathrm|operatorname|ce|pu)\s*\{/g;
  const pairs = bracketPairs(text);
  for (const match of before.matchAll(command)) {
    const brace = match.index! + match[0].length - 1;
    const pair = pairs.find(({ open }) => open.from === brace);
    if (!pair || pair.close.from >= position) return true;
  }
  return false;
}

function subscript(text: string, end: number): FormulaChange | null {
  if (/\d/.test(text[end] ?? "")) return null;
  const before = text.slice(0, end);
  const joined = /((?:\\[A-Za-z]+|[A-Za-z])_\{\d+)\}(\d)$/.exec(before);
  if (joined) return { from: end - 2, to: end, text: joined[2] + "}" };
  const greek = /\\([A-Za-z]+)\s*(\d)$/.exec(before);
  if (greek && isGreekCommand(greek[1])) {
    return { from: end - greek[0].length, to: end, text: "\\" + greek[1] + "_{" + greek[2] + "}" };
  }
  const variable = /(?:^|[^\\A-Za-z\d])([A-Za-z])(\d)$/.exec(before);
  return variable ? { from: end - 1, to: end, text: "_{" + variable[2] + "}" } : null;
}

function atomStart(text: string, end: number, pairs: BracketPair[]): number | null {
  const group = pairs.find(({ close }) => close.to === end);
  if (group) {
    const prefix = text.slice(0, group.open.from);
    if (group.open.text === "{") {
      if (/[_^]$/.test(prefix)) return atomStart(text, group.open.from - 1, pairs) ?? group.open.from;
      const command = /\\[A-Za-z]+$/.exec(prefix);
      if (command) return command.index;
    }
    return /\\left\s*$/.exec(prefix)?.index ?? group.open.from;
  }
  const token = /(?:\\[A-Za-z]+|\d+(?:\.\d+)?|[\p{L}\p{N}]+)$/u.exec(text.slice(0, end));
  if (!token) return null;
  if (/[_^]$/.test(text.slice(0, token.index))) return atomStart(text, token.index - 1, pairs) ?? token.index;
  return token.index;
}

function fraction(text: string, slash: number, end: number): FormulaChange | null {
  if (slash <= 0 || /[\\/]/.test(text[slash - 1]) || /\s/.test(text[slash - 1])) return null;
  const pairs = bracketPairs(text);
  const start = atomStart(text, slash, pairs);
  if (start === null || literalAt(text, slash)) return null;
  const pair = pairs.find(({ close }) => close.to === slash);
  const numerator = pair?.open.text === "("
    ? text.slice(pair.open.to, pair.close.from).replace(/\\right\s*$/, "") : text.slice(start, slash);
  const denominator = text.slice(slash + 1, end);
  const prefix = "\\frac{" + numerator + "}{";
  const after = start + prefix.length + denominator.length;
  return { from: start, to: end, text: prefix + denominator + "}", stops: [after, after + 1] };
}

function activeMatrix(text: string, caret: number): { end: number } | null {
  const commands = [...text.matchAll(/\\(?:\\|(?:begin|end)\{([A-Za-z*]+)\})|%[^\n]*/g)];
  const stack: string[] = [];
  for (const item of commands) {
    if (item.index! + item[0].length > caret) break;
    if (item[0].startsWith("\\begin")) stack.push(item[1]);
    else if (item[0].startsWith("\\end") && stack[stack.length - 1] === item[1]) stack.pop();
  }
  const name = stack[stack.length - 1];
  if (!name || !matrixNames.test(name)) return null;
  const depth = stack.length;
  for (const item of commands) {
    if (item.index! < caret) continue;
    if (item[0].startsWith("\\begin")) stack.push(item[1]);
    else if (item[0].startsWith("\\end") && stack[stack.length - 1] === item[1]) {
      stack.pop();
      if (stack.length < depth) return { end: item.index! + item[0].length };
    }
  }
  return { end: text.length };
}

function largerPair(text: string, start: number, end: number): BracketPair | undefined {
  return bracketPairs(text).find(({ open, close }) =>
    (open.text === "(" || open.text === "[") && open.to <= start && close.to >= end
    && !/\\(?:left|big[lL]?|Big[lL]?|bigg[lL]?|Bigg[lL]?)\s*$/.test(text.slice(0, open.from))
    && tallMath.test(text.slice(open.to, close.from)));
}

function enclosingBrace(text: string, caret: number): number | undefined {
  const pair = bracketPairs(text).find(({ open, close }) => open.to <= caret && close.from >= caret);
  return pair?.close.to;
}

type AssistKey = "edited" | "moved" | "exit" | null;

export class FormulaAssist {
  private value = "";
  private stops: number[] = [];

  constructor(private readonly input: HTMLTextAreaElement, private readonly overlay: HTMLPreElement, private readonly display: boolean) {
    input.addEventListener("scroll", () => this.scroll());
    input.addEventListener("selectionchange", () => this.paint());
    input.addEventListener("select", () => this.paint());
    input.addEventListener("click", () => this.paint());
    input.addEventListener("keyup", () => this.paint());
  }

  reset(): void {
    this.value = this.input.value;
    this.stops = [];
    this.paint();
  }

  inputChanged(event?: InputEvent): void {
    this.capture();
    const { value, selectionStart: at, selectionEnd } = this.input;
    if (event?.inputType === "insertText" && event.data?.length === 1 && at === selectionEnd && !literalAt(value, at)) {
      const typed = event.data;
      const emptyFraction = typed !== "/" || value[at - 2] === "\\" ? null
        : /\\frac\{\/$/.test(value.slice(0, at)) && value.startsWith("}{}", at)
          ? { from: at - 1, to: at, text: "" }
          : fillFormulaSnippet(at - 1, at, "\\frac{$1}{$2}$0", this.display);
      const change = triggeredFormulaSnippet(value, at, this.display, true)
        ?? (typed === "/" ? fraction(value, at - 1, at) ?? emptyFraction : /\d/.test(typed) ? subscript(value, at) : null);
      if (change) {
        this.apply(change);
        if (tallMath.test(change.text)) this.enlarge(change.from, change.from + change.text.length);
      } else if (typed === ")" || typed === "]") this.enlarge(at - 1, at);
    }
    this.paint();
  }

  keydown(event: KeyboardEvent): AssistKey {
    if (event.ctrlKey || event.altKey || event.metaKey) return null;
    const { value, selectionStart: from, selectionEnd: to } = this.input;
    const literal = literalAt(value, from);
    if (!literal && from < to && event.key.length === 1) {
      const visual = visualFormulaSnippet(event.key, value.slice(from, to), from, to, this.display);
      if (visual) { this.apply(visual); return "edited"; }
    }
    if (event.key !== "Tab" && event.key !== "Enter") return null;

    const matrix = literal ? null : activeMatrix(value, from);
    if (event.key === "Enter") {
      if (!matrix) return null;
      if (event.shiftKey) { this.move(matrix.end); return "moved"; }
      const indent = /^[\t ]*/.exec(value.slice(value.lastIndexOf("\n", from - 1) + 1, from))![0];
      this.apply({ from, to, text: " \\\\" + (this.display ? "\n" + indent : " ") });
      return "edited";
    }
    if (event.shiftKey) {
      const reached = this.stops.filter((stop) => stop <= from);
      const previous = reached[reached.length - 2];
      if (previous === undefined) return null;
      this.move(previous);
      return "moved";
    }
    if (!literal && from === to) {
      const manual = triggeredFormulaSnippet(value, from, this.display, false);
      const slash = value.lastIndexOf("/", from - 1);
      const denominator = slash >= 0 ? value.slice(slash + 1, from) : "";
      const plainFraction = /^[\p{L}\p{N}.]*$/u.test(denominator) ? fraction(value, slash, from) : null;
      const change = manual ?? plainFraction;
      if (change) {
        this.apply(change);
        if (tallMath.test(change.text)) this.enlarge(change.from, change.from + change.text.length);
        return "edited";
      }
    }
    const next = this.stops.find((stop) => stop > to);
    if (next !== undefined && (!matrix || next < matrix.end)) { this.move(next); return "moved"; }
    if (matrix) { this.apply({ from, to, text: " & " }); return "edited"; }
    const closing = enclosingBrace(value, to);
    if (closing !== undefined) { this.move(closing); return "moved"; }
    return "exit";
  }

  box(): void {
    const { value, selectionStart: from, selectionEnd: to } = this.input;
    const start = from === to ? 0 : from;
    const end = from === to ? value.length : to;
    this.apply({ from: start, to: end, text: "\\boxed{" + value.slice(start, end) + "}", stops: end === start ? [start + 7] : [] });
    this.paint();
  }

  private capture(): void {
    const value = this.input.value;
    if (value === this.value) return;
    let start = 0;
    while (start < value.length && start < this.value.length && value[start] === this.value[start]) start++;
    let end = this.value.length;
    let newEnd = value.length;
    while (end > start && newEnd > start && value[newEnd - 1] === this.value[end - 1]) { end--; newEnd--; }
    this.mapStops(start, end, newEnd - start);
    this.value = value;
  }

  private mapStops(from: number, to: number, length: number): void {
    this.stops = this.stops.filter((stop) => stop <= from || stop >= to)
      .map((stop) => stop <= from ? stop : stop + length - (to - from));
  }

  private apply(change: FormulaChange): void {
    this.capture();
    this.mapStops(change.from, change.to, change.text.length);
    this.input.setRangeText(change.text, change.from, change.to, "end");
    this.value = this.input.value;
    if (!change.stops?.length) return;
    this.stops = [...new Set([...this.stops, ...change.stops])].sort((a, b) => a - b);
    this.move(change.stops[0]);
  }

  private enlarge(start: number, end: number): void {
    const text = this.input.value;
    const pair = largerPair(text, start, end);
    if (!pair) return;
    const caret = this.input.selectionStart;
    this.apply({ from: pair.close.from, to: pair.close.from, text: "\\right" });
    this.apply({ from: pair.open.from, to: pair.open.from, text: "\\left" });
    this.move(caret + 5 + (caret > pair.close.from ? 6 : 0));
  }

  private move(at: number): void {
    this.input.setSelectionRange(at, at);
    this.paint();
  }

  private scroll(): void {
    this.overlay.scrollTop = this.input.scrollTop;
    this.overlay.scrollLeft = this.input.scrollLeft;
  }

  private paint(): void {
    if (this.input.hidden) return;
    const { value, selectionStart: caret } = this.input;
    const doc = this.overlay.ownerDocument;
    const pairs = bracketPairs(value);
    const active = pairs.find(({ open, close }) =>
      caret === open.from || caret === open.to || caret === close.from || caret === close.to)
      ?? pairs.find(({ open, close }) => open.to < caret && close.from > caret);
    const highlights = pairs.flatMap((pair) => [pair.open, pair.close].map((bracket) => ({ bracket, pair })));
    highlights.sort((a, b) => a.bracket.from - b.bracket.from);
    const fragment = doc.createDocumentFragment();
    let offset = 0;
    for (const { bracket, pair } of highlights) {
      fragment.append(value.slice(offset, bracket.from));
      const span = doc.createElement("span");
      span.className = "desk-math-bracket";
      span.dataset.depth = String(pair.depth % 3);
      span.classList.toggle("is-current", pair === active);
      span.textContent = bracket.text;
      fragment.append(span);
      offset = bracket.to;
    }
    fragment.append(value.slice(offset), "\u200b");
    this.overlay.replaceChildren(fragment);
    this.scroll();
  }
}
