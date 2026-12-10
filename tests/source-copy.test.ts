import { describe, expect, it } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import { compactMarkdown, selectedSource } from "../src/editor/source-copy";

describe("copy compression", () => {
  it("removes block blank lines in compact mode while retaining CRLF", () => {
    const text = "# Heading\r\n\r\nFirst paragraph\r\n\r\nSecond paragraph\r\n\r\n- One\r\n\r\n- Two\r\n";
    expect(compactMarkdown(text, "original")).toBe(text);
    expect(compactMarkdown(text, "compact")).toBe("# Heading\r\nFirst paragraph\r\nSecond paragraph\r\n- One\r\n- Two\r\n");
  });
  it("keeps code, math, front matter and HTML internal blank lines", () => {
    const text = "---\na: 1\n\nb: 2\n---\n\n> ```\n> a\n\n> b\n> ```\n\n    a\n\n    b\n\n$$\nx\n\ny\n$$\n\n<div>\nx\n\ny\n</div>\n";
    const result = compactMarkdown(text, "compact");
    expect(result).toContain("---\na: 1\n\nb: 2\n---");
    expect(result).toContain("> ```\n> a\n\n> b\n> ```");
    expect(result).toContain("    a\n\n    b");
    expect(result).toContain("$$\nx\n\ny\n$$");
    expect(result).toContain("<div>\nx\n\ny\n</div>");
  });
  it("retains semantic separators in safe mode and reduces repeated blank lines", () => {
    const text = "Alpha\n\n\nBeta\n\n> quote\n\nplain\n\n# Heading\n\nOther\n\n- first\n\n- second\n\n| A | B |\n| - | - |\n| C | D |\n";
    const result = compactMarkdown(text, "safe");
    expect(result).toContain("Alpha\n\nBeta");
    expect(result).toContain("> quote\n\nplain");
    expect(result).toContain("- first\n\n- second");
    expect(result).toContain("| A | B |\n| - | - |\n| C | D |");
    expect(result).not.toContain("Alpha\n\n\nBeta");
  });
  it("keeps fenced code blanks when the selection omits its delimiters", () => {
    const text = "Before\n\n```\nfirst\n\nsecond\n```\n\nAfter";
    const from = text.indexOf("first"), to = text.indexOf("second") + "second".length;
    const state = EditorState.create({ doc: text, selection: EditorSelection.range(from, to) });
    expect(selectedSource(state, true, "compact")).toBe("first\n\nsecond");
  });
  it("returns literal selections for non-Markdown documents", () => {
    const state = EditorState.create({ doc: "a\n\nb", selection: EditorSelection.range(0, 4) });
    expect(selectedSource(state, false, "compact")).toBe("a\n\nb");
  });
  it("does not treat a thematic rule without a closer as front matter", () => {
    expect(compactMarkdown("---\n\n# T\n\nBody\n", "compact")).toBe("---\n# T\nBody\n");
  });
  it("keeps blanks until the matching display-math delimiter width", () => {
    const text = "$$$$\na\n\n$$\nb\n\nc\n$$$$\n\nAfter";
    expect(compactMarkdown(text, "compact")).toBe("$$$$\na\n\n$$\nb\n\nc\n$$$$\nAfter");
  });  it("preserves blanks through nested raw HTML and comment contents", () => {
    const text = "<div><div>one</div>\n<!-- </div> -->\n\ntwo\n</div>\n\nAfter";
    expect(compactMarkdown(text, "compact")).toBe("<div><div>one</div>\n<!-- </div> -->\n\ntwo\n</div>\nAfter");
  });});



describe("bracket display math", () => {
  it.each(["\n", "\r\n"])("keeps internal blank lines for %j and removes outside gaps", (newline) => {
    const text = ["Before", "", "\\[", "x + y", "", "z", "\\]", "", "After"].join(newline);
    expect(compactMarkdown(text, "compact")).toBe(["Before", "\\[", "x + y", "", "z", "\\]", "After"].join(newline));
  });

  it("preserves a partial selection inside a closed formula", () => {
    const text = "Before\n\n\\[\nfirst\n\nsecond\n\\]\n\nAfter";
    const from = text.indexOf("first"), to = text.indexOf("second") + "second".length;
    const state = EditorState.create({ doc: text, selection: EditorSelection.range(from, to) });
    expect(selectedSource(state, true, "compact")).toBe("first\n\nsecond");
  });

  it("keeps nested quote/list prefixes and closing delimiters at line end", () => {
    const text = "> - \\[ a +\n>   b\n\n>   c \\]\n\nAfter";
    expect(compactMarkdown(text, "compact")).toBe("> - \\[ a +\n>   b\n\n>   c \\]\nAfter");
  });

  it("ignores escaped and inline openers as well as unclosed blocks", () => {
    for (const text of ["\\\\[\nfirst\n\nsecond\n\\]", "Prose \\[\nfirst\n\nsecond\n\\]", "\\[\nfirst\n\nsecond"]) {
      expect(compactMarkdown(text, "compact")).toBe(text.replace("\n\n", "\n"));
    }
  });

  it("ignores escaped closers and display delimiters inside code or HTML", () => {
    const text = "```\n\\[\nx\n\ny\n\\]\n```\n\n<div>\n\\[\na\n\nb\n\\]\n</div>\n\n\\[\nx\n\ny\n\\\\]\n\nz";
    const result = compactMarkdown(text, "compact");
    expect(result).toContain("```\n\\[\nx\n\ny\n\\]\n```");
    expect(result).toContain("<div>\n\\[\na\n\nb\n\\]\n</div>");
    expect(result).toContain("\\[\nx\ny\n\\\\]\nz");
  });

  it("does not treat dollar delimiters inside bracket math as a new block", () => {
    const text = "\\[\nx\n\n$$\ny\n\\]\n\nOutside\n\nAfter";
    expect(compactMarkdown(text, "compact")).toBe("\\[\nx\n\n$$\ny\n\\]\nOutside\nAfter");
  });
});

it.each(["safe", "compact"] as const)("preserves bracket-math internal spacing in %s mode", (mode) => {
  const text = "Before\n\n\\[ x\n\n y \\]\n\nAfter\n";
  expect(compactMarkdown(text, mode)).toContain("\\[ x\n\n y \\]");
});

it("keeps blank lines inside display math with delimiters beside the TeX", () => {
  const text = "Before\n\n$$a\n\nb$$\n\nAfter\n\n$$single$$\n\nEnd";
  expect(compactMarkdown(text, "compact")).toBe("Before\n$$a\n\nb$$\nAfter\n$$single$$\nEnd");
});

it("does not treat inline double dollars followed by prose as an opening fence", () => {
  const text = "$$x$$ plus prose\n\nAfter\n\nEnd";
  expect(compactMarkdown(text, "compact")).toBe("$$x$$ plus prose\nAfter\nEnd");
});
