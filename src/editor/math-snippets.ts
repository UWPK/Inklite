export interface FormulaChange {
  from: number;
  to: number;
  text: string;
  stops?: number[];
}

const greek = {
  "@a": "alpha", "@b": "beta", "@g": "gamma", "@G": "Gamma", "@d": "delta", "@D": "Delta",
  "@e": "epsilon", ":e": "varepsilon", "@z": "zeta", "@h": "eta", "@t": "theta", "@T": "Theta",
  ":t": "vartheta", "@i": "iota", "@k": "kappa", "@l": "lambda", "@L": "Lambda", "@m": "mu",
  "@n": "nu", "@x": "xi", "@X": "Xi", "@p": "pi", "@P": "Pi", "@r": "rho", "@s": "sigma",
  "@S": "Sigma", "@u": "upsilon", "@U": "Upsilon", "@f": "phi", "@F": "Phi", ":f": "varphi",
  "@c": "chi", "@y": "psi", "@Y": "Psi", "@o": "omega", "@O": "Omega",
};

const automatic = {
  "//": "\\frac{$1}{$2}$0", sq: "\\sqrt{$1}$0", sr: "^{2}", cb: "^{3}", rd: "^{$1}$0",
  "<->": "\\leftrightarrow ", "->": "\\to ", "!>": "\\mapsto ", "=>": "\\implies ",
  "+-": "\\pm ", "-+": "\\mp ", "!=": "\\neq ", "<=": "\\leq ", ">=": "\\geq ",
  "...": "\\dots ",
  ...Object.fromEntries(Object.entries(greek).map(([trigger, name]) => [trigger, "\\" + name + " "])),
};

const environments = {
  mat: "matrix", pmat: "pmatrix", bmat: "bmatrix", Bmat: "Bmatrix", vmat: "vmatrix",
  Vmat: "Vmatrix", case: "cases", align: "aligned", gather: "gathered",
};

const manual = {
  _: "_{$1}$0", invs: "^{-1}", conj: "^{*}",
  root: "\\sqrt[$1]{$2}$0", text: "\\text{$1}$0", bf: "\\mathbf{$1}$0", rm: "\\mathrm{$1}$0",
  mcal: "\\mathcal{$1}$0", mbb: "\\mathbb{$1}$0", hat: "\\hat{$1}$0", bar: "\\bar{$1}$0",
  dot: "\\dot{$1}$0", ddot: "\\ddot{$1}$0", vec: "\\vec{$1}$0", tilde: "\\tilde{$1}$0",
  sum: "\\sum_{$1}^{$2} $0", prod: "\\prod_{$1}^{$2} $0", lim: "\\lim_{$1 \\to $2} $0",
  int: "\\int $1 \\, \\mathrm{d}$2$0", dint: "\\int_{$1}^{$2} $3 \\, \\mathrm{d}$4$0",
  par: "\\frac{\\partial $1}{\\partial $2}$0", deriv: "\\frac{\\mathrm{d}$1}{\\mathrm{d}$2}$0",
  set: "\\{$1\\}$0", avg: "\\langle $1 \\rangle$0", norm: "\\lVert $1 \\rVert$0",
  ceil: "\\lceil $1 \\rceil$0", floor: "\\lfloor $1 \\rfloor$0",
  tag: "\\tag{$1}$0", ce: "\\ce{$1}$0", pu: "\\pu{$1}$0",
  arr: "\\begin{array}{$1}\n$2\n\\end{array}",
  ...Object.fromEntries(Object.entries(environments).map(([trigger, name]) => [
    trigger, "\\begin{" + name + "}\n$1\n\\end{" + name + "}",
  ])),
  ...Object.fromEntries([
    "sin", "cos", "tan", "arcsin", "arccos", "arctan", "log", "ln", "exp", "det",
    "infty", "nabla", "times", "cdot", "approx", "in", "notin", "cup", "cap", "subseteq", "emptyset",
    "forall", "exists", "perp", "parallel", "iff",
  ].map((name) => [name, "\\" + name + " "])),
};

const visual: Record<string, [string, string]> = {
  U: ["\\underbrace{", "}_{$1}$0"],
  O: ["\\overbrace{", "}^{$1}$0"],
  C: ["\\cancel{", "}$0"],
  K: ["\\cancelto{$1}{", "}$0"],
  B: ["\\underset{$1}{", "}$0"],
  S: ["\\sqrt{", "}$0"],
  "(": ["(", ")$0"],
  "[": ["[", "]$0"],
  "{": ["{", "}$0"],
};

const autoEntries = Object.entries(automatic).sort(([a], [b]) => b.length - a.length);
const manualEntries = Object.entries(manual).sort(([a], [b]) => b.length - a.length);

function escaped(text: string, position: number): boolean {
  let backslashes = 0;
  while (position && text[--position] === "\\") backslashes++;
  return backslashes % 2 === 1;
}

export function fillFormulaSnippet(from: number, to: number, template: string, display: boolean, selection = ""): FormulaChange {
  const fields: { index: number; position: number }[] = [];
  const pieces = template.split(/(\$[0-9]|\$&)/);
  let text = "";
  for (const piece of pieces) {
    if (piece === "$&") text += selection;
    else if (/^\$[0-9]$/.test(piece)) {
      const index = Number(piece[1]);
      fields.push({ index: index || 10, position: from + text.length });
    } else text += display ? piece : piece.replace(/\n/g, " ");
  }
  return { from, to, text, stops: fields.sort((a, b) => a.index - b.index).map((field) => field.position) };
}

export function triggeredFormulaSnippet(text: string, end: number, display: boolean, immediately: boolean): FormulaChange | null {
  const before = text.slice(0, end);
  const entries = immediately ? autoEntries : manualEntries;
  for (const [trigger, replacement] of entries) {
    const start = end - trigger.length;
    if (!before.endsWith(trigger) || escaped(text, start)) continue;
    if (/^[A-Za-z]/.test(trigger) && !["sr", "cb", "rd"].includes(trigger) && /[A-Za-z]/.test(text[start - 1] ?? "")) continue;
    if (/\\[A-Za-z]+$/.test(text.slice(0, start)) && /^[A-Za-z]/.test(trigger)) continue;
    return fillFormulaSnippet(start, end, replacement, display);
  }
  return null;
}

export function visualFormulaSnippet(key: string, selection: string, from: number, to: number, display: boolean): FormulaChange | null {
  const wrap = visual[key];
  if (!wrap) return null;
  return fillFormulaSnippet(from, to, wrap[0] + "$&" + wrap[1], display, selection);
}

export function isGreekCommand(name: string): boolean {
  return Object.values(greek).includes(name);
}
