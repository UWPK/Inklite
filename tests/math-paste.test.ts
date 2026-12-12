import { afterEach, expect, it } from "vitest";
import { editorViewCtx } from "@milkdown/kit/core";
import type { Editor } from "@milkdown/kit/core";
import { createEditor } from "../src/editor/milkdown";
import { docToMarkdown, markdownToDoc } from "../src/editor/serializer";

let editor: Editor | undefined;
afterEach(async () => { await editor?.destroy(); editor = undefined; document.body.replaceChildren(); });
async function mount(text = "") {
  const root = document.createElement("div"); document.body.append(root);
  return editor = await createEditor({ root, initial: text });
}
function blocks(ed: Editor) {
  return ed.action((ctx) => {
    const result: string[] = [];
    ctx.get(editorViewCtx).state.doc.descendants((node) => { if (node.type.name === "block_math") result.push(node.attrs.value); });
    return result;
  });
}
function paste(ed: Editor, text: string, html = "") {
  return ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const event = { preventDefault() {}, clipboardData: { getData: (type: string) => type === "text/plain" ? text : type === "text/html" ? html : "" } } as ClipboardEvent;
    return view.someProp("handlePaste", (handler) => handler(view, event, undefined as never));
  });
}
it("loads and switches to both display formula forms", async () => {
  const ed = await mount("$$x^2$$\n\n$$\ny^2\n$$");
  expect(blocks(ed)).toEqual(["x^2", "y^2"]);
  markdownToDoc(ed, "$$z^2$$");
  expect(blocks(ed)).toEqual(["z^2"]);
});
it("pastes plain and simple HTML clipboard formulas", async () => {
  const ed = await mount();
  expect(paste(ed, "$$x^2$$")).toBe(true);
  expect(blocks(ed)).toEqual(["x^2"]);
  markdownToDoc(ed, "");
  expect(paste(ed, "$$\ny^2\n$$", "<div>$$<br>y^2<br>$$</div>")).toBe(true);
  expect(blocks(ed)).toEqual(["y^2"]);
});
it("protects code, currency and HTML content", async () => {
  const ed = await mount("```\n$$x$$\n```\n\n$5 and $10");
  expect(blocks(ed)).toEqual([]);
  markdownToDoc(ed, "");
  expect(paste(ed, "$$x$$", "<table><tr><td>$$x$$</td></tr></table>")).toBe(true);
  expect(blocks(ed)).toEqual([]);
  markdownToDoc(ed, "");
  expect(paste(ed, "$$x$$", "<p><strong>$$x$$</strong></p>")).toBe(true);
  expect(blocks(ed)).toEqual([]);
});

it("does not promote inline or escaped dollar text", async () => {
  const ed = await mount("Before $$x$$ after\n\n\\$\\$y\\$\\$");
  expect(blocks(ed)).toEqual([]);
});
it("does not intercept formulas when pasting into code", async () => {
  const ed = await mount("```\ncode\n```");
  ed.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const event = { clipboardData: { getData: (type: string) => type === "text/plain" ? "$$x$$" : type === "text/html" ? "<p>$$x$$</p>" : "" } } as ClipboardEvent;
    expect(view.someProp("handlePaste", (handler) => handler(view, event, undefined as never))).not.toBe(true);
  });
  expect(blocks(ed)).toEqual([]);
});

it("accepts a single formula in styled web containers", async () => {
  const ed = await mount();
  expect(paste(ed, "$$x^2$$", '<div class="copy" style="color:red"><span class="math">$$x^2$$</span></div>')).toBe(true);
  expect(blocks(ed)).toEqual(["x^2"]);
});
it("preserves styled multi-paragraph content and unmatched clipboard text", async () => {
  const ed = await mount();
  paste(ed, "Text\n\n$$x$$", '<div class="message"><p>Text</p><p>$$x$$</p></div>');
  expect(blocks(ed)).toEqual([]);
  markdownToDoc(ed, "");
  paste(ed, "$$x$$", '<span class="math">$$y$$</span>');
  expect(blocks(ed)).toEqual([]);
});
it("recovers standalone and mixed display and inline MathML annotations", async () => {
  const ed = await mount();
  const mathml = '<math display="block"><semantics><mrow><mi>x</mi></mrow><annotation encoding="application/x-tex">x^2</annotation></semantics></math>';
  expect(paste(ed, "x²", `<div class="formula">${mathml}</div>`)).toBe(true);
  expect(blocks(ed)).toEqual(["x^2"]);
  markdownToDoc(ed, "");
  const katex = '<span class="katex-display"><span class="katex"><span class="katex-mathml">' + mathml + '</span><span class="katex-html">x²</span></span></span>';
  expect(paste(ed, "x²", katex)).toBe(true);
  expect(blocks(ed)).toEqual(["x^2"]);
  markdownToDoc(ed, "");
  paste(ed, "before x² after", `<p><strong>before</strong></p>${mathml}<p><a href="https://example.org">after</a></p>`);
  expect(blocks(ed)).toEqual(["x^2"]);
  expect(document.querySelector("strong")?.textContent).toBe("before");
  expect(document.querySelector("a")?.textContent).toBe("after");
  markdownToDoc(ed, "");
  paste(ed, "a x² b", "<p>a " + mathml.replace(' display="block"', '') + " b</p>");
  expect(document.querySelectorAll(".desk-math-inline .katex")).toHaveLength(1);
  expect(blocks(ed)).toEqual([]);
});


it("preserves an equation and the following item when double dollars start a list item", async () => {
  const ed = await mount("- $$x^2$$\n- second\n");
  ed.action((ctx) => {
    const doc = ctx.get(editorViewCtx).state.doc;
    const formulas: string[] = [];
    doc.descendants((node) => { if (/_math$/.test(node.type.name)) formulas.push(node.attrs.value); });
    expect(formulas).toEqual(["x^2"]);
    expect(doc.textContent).toContain("second");
  });
});

it("imports chat TeX and references before serialization and keeps code literal", async () => {
  const ed = await mount();
  const inline = '<span data-math-source="x_i" data-math-display="false">\\(x_i\\)</span>';
  const display = '<span data-math-source="a_b + c" data-math-display="true">\\[a_b + c\\]</span>';
  const link = '<span data-prompt-link-label="file" data-prompt-link-href="/D:/a_b.py:12">[file](/D:/a_b.py:12)</span>';
  expect(paste(ed, "", '<p>正文' + inline + link + '</p>' + display + '<pre><code>' + inline + '</code></pre>')).toBe(true);
  for (let pass = 0; pass < 3; pass++) {
    expect(blocks(ed)).toEqual(["a_b + c"]);
    expect(document.querySelectorAll(".desk-math-inline")).toHaveLength(1);
    expect(document.querySelector("a")?.getAttribute("href")).toBe("/D:/a_b.py:12");
    expect(docToMarkdown(ed)).toContain("\\(x_i\\)");
    markdownToDoc(ed, docToMarkdown(ed));
  }
});

it("imports chat math when only the table is copied", async () => {
  const ed = await mount();
  const html = '<table><tr><th>公式</th></tr><tr><td><span data-math-display="false" data-math-source="x_i">\\(x_i\\)</span></td></tr></table>';
  expect(paste(ed, "", html)).toBe(true);
  expect(document.querySelectorAll("table .desk-math-inline")).toHaveLength(1);
});

it("does not promote escaped bracket examples to math", async () => {
  await mount(String.raw`\\[ a_b \\]

\\(x_i\\)`);
  expect(document.querySelectorAll(".desk-math")).toHaveLength(0);
});
