import type { Node } from "@milkdown/kit/transformer";
import type { Extension as FromMarkdownExtension, Handle } from "mdast-util-from-markdown";
import type { Code, Construct, Extension, State, Tokenizer } from "micromark-util-types";
import type { Processor } from "unified";

declare module "micromark-util-types" {
  interface TokenTypeMap {
    latexInlineMath: "latexInlineMath";
    latexDisplayMath: "latexDisplayMath";
    latexDollarMath: "latexDollarMath";
    latexMathLine: "latexMathLine";
  }
}

function lineEnding(code: Code): boolean {
  return code === -5 || code === -4 || code === -3; // LF, CR, CRLF
}

function delimitedMath(kind: "inline" | "brackets" | "dollars"): Construct {
  const dollars = kind === "dollars";
  const display = kind !== "inline";
  const type = dollars ? "latexDollarMath" : display ? "latexDisplayMath" : "latexInlineMath";
  const opening = dollars ? 36 : display ? 91 : 40; // $, [, (
  const closing = display ? 93 : 41; // ], )

  const tokenize: Tokenizer = function (effects, ok, nok) {
    const context = this;
    let doubled = false;
    let letters = 0;
    let hasMathSymbol = false;
    let hasContent = false;
    let openingLineHasContent = false;
    let lineHasContent = false;
    let multiline = false;
    return start;

    function start(code: Code): State | undefined {
      effects.enter(type);
      effects.enter("latexMathLine");
      effects.consume(code); // first part of the delimiter
      return secondOpeningCharacter;
    }

    function secondOpeningCharacter(code: Code): State | undefined {
      if (!dollars && !doubled && code === 92) {
        doubled = true;
        effects.consume(code);
        return secondOpeningCharacter;
      }
      if (code !== opening) return nok(code);
      effects.consume(code);
      return dollars ? startDollarContent : content;
    }

    function startDollarContent(code: Code): State | undefined {
      return code === 36 ? nok(code) : content(code);
    }

    function markContent(): void {
      hasContent = lineHasContent = true;
      if (!multiline) openingLineHasContent = true;
    }

    function content(code: Code): State | undefined {
      if (code === null) return nok(code);
      if (lineEnding(code)) {
        if (!display) return nok(code);
        // Flow lookahead for a paragraph interruption only has this first line.
        if (context.interrupt) return ok(code);
        effects.exit("latexMathLine");
        multiline = true;
        lineHasContent = false;
        return consumeEnding(code);
      }
      if (code === 92) {
        effects.consume(code);
        return afterContentBackslash;
      }
      if (dollars && code === 36) {
        effects.consume(code);
        return afterDollar;
      }
      if (doubled && !display) {
        if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) letters++;
        else hasMathSymbol = true;
      }
      if (code !== 32 && code !== -2 && code !== -1) markContent();
      effects.consume(code);
      return content;
    }

    function consumeEnding(code: Code): State {
      effects.enter("lineEnding");
      effects.consume(code);
      effects.exit("lineEnding");
      return nextLine;
    }

    function nextLine(code: Code): State | undefined {
      // Require the list/quote prefix that opened the formula.
      if (code === null || context.parser.lazy[context.now().line]) return nok(code);
      if (!lineEnding(code)) effects.enter("latexMathLine");
      return lineEnding(code) ? consumeEnding(code) : content(code);
    }

    function afterDollar(code: Code): State | undefined {
      if (code !== 36) {
        markContent();
        return content(code);
      }
      // Leave same-line math and standalone fences to remark-math. A fence
      // sharing the first or last line of multiline TeX is closed here.
      if (!multiline || !hasContent || !(openingLineHasContent || lineHasContent)) return nok(code);
      effects.consume(code);
      return endOfBlock;
    }

    function afterContentBackslash(code: Code): State | undefined {
      if (dollars) {
        markContent();
        if (code === 36 || code === 92) {
          effects.consume(code);
          return content;
        }
        return content(code);
      }
      if (doubled) {
        if (code === 92) {
          effects.consume(code);
          return afterDoubleBackslash;
        }
        if (code === closing) return nok(code);
        hasMathSymbol = true;
        markContent();
        return content(code);
      }
      return afterDelimiter(code);
    }

    function afterDoubleBackslash(code: Code): State | undefined {
      if (code === closing || code === opening) return afterDelimiter(code);
      markContent();
      return content(code);
    }

    function afterDelimiter(code: Code): State | undefined {
      if (code === opening) return nok(code);
      if (code === closing) {
        // Preserve deliberately escaped prose such as double-slash (literal).
        if (!hasContent || (!hasMathSymbol && letters > 1)) return nok(code);
        effects.consume(code);
        if (display) return endOfBlock;
        effects.exit("latexMathLine");
        effects.exit(type);
        return ok;
      }
      // Treat a double backslash as one escaped pair. In TeX it often ends a row.
      if (code === 92) {
        hasContent = true;
        effects.consume(code);
        return content;
      }
      hasContent = true;
      return content(code);
    }

    function endOfBlock(code: Code): State | undefined {
      if (code === 32 || code === -2 || code === -1) {
        effects.consume(code);
        return endOfBlock;
      }
      if (code !== null && !lineEnding(code)) return nok(code);
      effects.exit("latexMathLine");
      effects.exit(type);
      return ok(code);
    }
  };

  return { tokenize, concrete: display };
}

function enterMath(display: boolean, brackets = true): Handle {
  return function (token) {
    const data = brackets ? { latexBrackets: true } : undefined;
    this.enter(display ? { type: "math", meta: null, value: "", data } : { type: "inlineMath", value: "", data }, token);
  };
}

function bracketContent(raw: string): string {
  if (!raw.startsWith("\\\\")) return raw.slice(2, -2);
  // Chat Markdown can double both delimiters and the paired TeX norm bars.
  return raw.slice(3, -3).replace(/\\\\\|(.+?)\\\\\|/g, "\\|$1\\|");
}

const exitMath: Handle = function (token) {
  const node = this.stack[this.stack.length - 1];
  if (node.type === "math" || node.type === "inlineMath") {
    const raw = this.sliceSerialize(token).trimEnd();
    node.value = bracketContent(raw).trim();
  }
  this.exit(token);
};

const syntax: Extension = {
  text: { 92: delimitedMath("inline") },
  flow: { 92: delimitedMath("brackets"), 36: delimitedMath("dollars") },
};
const fromMarkdown: FromMarkdownExtension = {
  enter: { latexInlineMath: enterMath(false), latexDisplayMath: enterMath(true), latexDollarMath: enterMath(true, false) },
  exit: { latexInlineMath: exitMath, latexDisplayMath: exitMath, latexDollarMath: exitMath },
};

/** Read backslash math and multiline equations with dollars beside the TeX. */
export function remarkLatexBrackets(this: Processor): void {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(syntax);
  (data.fromMarkdownExtensions ??= []).push(fromMarkdown);
}

/** Pandoc's Markdown reader defaults to dollar delimiters. Rewrite only formulas
 * identified by the parser, so cached source and code examples stay intact. */
export function bracketMathForPandoc(markdown: string, tree: Node): string {
  const parts: string[] = [];
  let copied = 0;
  const visit = (node: Node & { children?: Node[] }) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined && node.data && "latexBrackets" in node.data) {
      const raw = markdown.slice(start, end);
      const trimmed = raw.trimEnd();
      const fence = node.type === "math" ? "$$" : "$";
      let value = bracketContent(trimmed);
      if (node.type === "math") {
        // Pandoc ends a math block at a blank line. A TeX comment preserves
        // the line layout and the list/quote prefixes without ending the block.
        value = value.replace(/(?<=\n)(?:[\t ]*>)*[\t ]*(?=\r?\n)/g, (prefix) => prefix + "%");
      } else {
        value = value.trim();
      }
      parts.push(markdown.slice(copied, start), fence, value, fence, raw.slice(trimmed.length));
      copied = end;
    }
    node.children?.forEach(visit);
  };
  visit(tree);
  return parts.length ? parts.join("") + markdown.slice(copied) : markdown;
}
