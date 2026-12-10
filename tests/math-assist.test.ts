import { expect, it } from "vitest";
import { FormulaAssist } from "../src/editor/math-assist";

function formula(value = "", display = true) {
  const input = document.createElement("textarea");
  const overlay = document.createElement("pre");
  input.value = value;
  input.setSelectionRange(value.length, value.length);
  const assist = new FormulaAssist(input, overlay, display);
  assist.reset();
  const type = (text: string, inputType = "insertText", isComposing = false) => {
    for (const char of text) {
      input.setRangeText(char, input.selectionStart, input.selectionEnd, "end");
      assist.inputChanged(isComposing
        ? undefined : new InputEvent("input", { inputType, data: char }));
    }
  };
  const key = (key: string, shiftKey = false) => {
    const result = assist.keydown(new KeyboardEvent("keydown", { key, shiftKey }));
    assist.inputChanged();
    return result;
  };
  return { input, overlay, type, key, assist };
}

it("expands auto fractions and tab-outs without losing nested operands", () => {
  const { input, type, key } = formula("(a+b)");
  type("/x");
  expect(input.value).toBe("\\frac{a+b}{x}");
  expect(input.selectionStart).toBe(input.value.length - 1);
  expect(key("Tab")).toBe("moved");
  expect(input.selectionStart).toBe(input.value.length);
  expect(key("Tab")).toBe("exit");
});

it("navigates multi-field snippets forward and backward after typing", () => {
  const { input, type, key } = formula();
  type("//");
  type("a");
  expect(key("Tab")).toBe("moved");
  type("b");
  expect(input.value).toBe("\\frac{a}{b}");
  expect(key("Tab", true)).toBe("moved");
  expect(input.selectionStart).toBe(6);
});

it("inserts matrix cells and rows and exits the environment", () => {
  const { input, type, key } = formula("bmat");
  expect(key("Tab")).toBe("edited");
  type("a");
  key("Tab");
  type("b");
  key("Enter");
  type("c");
  expect(input.value).toBe("\\begin{bmatrix}\na & b \\\\\nc\n\\end{bmatrix}");
  expect(key("Enter", true)).toBe("moved");
  expect(input.selectionStart).toBe(input.value.length);
});

it("enlarges brackets surrounding a tall expression and colors matching pairs", () => {
  const { input, overlay, type } = formula("(a)");
  input.setSelectionRange(2, 2);
  type("/b");
  expect(input.value).toBe("\\left(\\frac{a}{b}\\right)");
  expect(overlay.querySelectorAll(".desk-math-bracket")).toHaveLength(6);
  expect(overlay.querySelectorAll(".desk-math-bracket.is-current")).toHaveLength(2);
});

it("supports selection snippets, boxing and plain-text paste without rewriting", () => {
  const { input, type, key, assist } = formula("a+b");
  input.setSelectionRange(0, 3);
  expect(key("U")).toBe("edited");
  type("n");
  expect(input.value).toBe("\\underbrace{a+b}_{n}");
  assist.box();
  expect(input.value).toBe("\\boxed{\\underbrace{a+b}_{n}}");
  type(" x2", "insertFromPaste");
  type(" @a", "insertText", true);
  expect(input.value.endsWith(" x2 @a")).toBe(true);
});

it("combines numeric subscripts without rewriting literal TeX groups", () => {
  const { input, type } = formula();
  type("x123");
  expect(input.value).toBe("x_{123}");
  type(" @t2");
  expect(input.value).toBe("x_{123} \\theta_{2}");
  const literal = formula("\\text{}");
  literal.input.setSelectionRange(6, 6);
  literal.type("sq x2 @a");
  expect(literal.input.value).toBe("\\text{sq x2 @a}");
});
