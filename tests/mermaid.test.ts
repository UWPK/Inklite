import { expect, it, vi } from "vitest";
import { createEditor } from "../src/editor/milkdown";
import { docToMarkdown } from "../src/editor/serializer";
import { docToHtml } from "../src/editor/html-serializer";
import { buildPrintHtml } from "../src/export/academic-print";
import { mermaidBody, renderExportDiagrams } from "../src/editor/mermaid";

it("unwraps a Markdown example inside a diagram, preserving labels and separate blocks", () => {
  const body = 'flowchart TD\n  A["第一行<br/>第二行"] --> B';
  const fenced = "```mermaid\n" + body + "\n```";
  expect(mermaidBody(fenced)).toBe(body);
  expect(mermaidBody("```mermaid\n" + body)).toBe(body);
  expect(mermaidBody(fenced + "\n" + fenced)).toBe(fenced + "\n" + fenced);
  expect(mermaidBody(body)).toBe(body);
});

vi.mock("mermaid", () => ({ default: {
  initialize() {},
  render: async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' }),
} }));

it("previews Mermaid and exports a static diagram while keeping fenced source", async () => {
  const root = document.body.appendChild(document.createElement("div"));
  const source = "```mermaid\nflowchart LR\nA --> B\n```";
  const editor = await createEditor({ root, initial: source });
  try {
    await vi.waitFor(() => expect(root.querySelector(".desk-diagram img")).toBeTruthy());
    const html = docToHtml(editor);
    const print = await buildPrintHtml(html, { title: "", docPath: null, resolveImage: async () => "" });
    expect(print.includes("data:image/svg+xml;base64,")).toBe(true);
    const container = document.createElement("div");
    container.innerHTML = '<pre><code class="language-mermaid">graph LR; A-->B</code></pre><pre>code</pre>';
    await renderExportDiagrams(container);
    expect(container.querySelector("img")?.src).toMatch(/^data:image\/svg/);
    expect(container.querySelector("pre")?.textContent).toBe("code");
    root.querySelector<HTMLButtonElement>(".desk-diagram")!.click();
    expect(root.querySelector("pre")?.hidden).toBe(false);
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await vi.waitFor(() => expect(root.querySelector("pre")?.hidden).toBe(true));
    expect(docToMarkdown(editor).trim()).toBe(source);
  } finally {
    await editor.destroy();
    root.remove();
  }
});
