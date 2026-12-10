import { describe, expect, it } from "vitest";
import { enhanceAcademicPrint } from "../src/export/academic-dom";

function rootWith(html: string): HTMLElement {
  const root = document.createElement("main"); root.id = "write"; root.innerHTML = html; return root;
}

describe("academic print DOM enhancement", () => {
  it("wraps an image and adjacent numbered caption without changing content or links", () => {
    const root = rootWith('<p id="image"><a href="full.png"><img src="img.png" alt="sample"></a></p><p id="caption">图 1.2　<strong>结果</strong> <a href="ref">来源</a></p><p>后续正文。</p>');
    const image = root.querySelector("img")!, caption = root.querySelector("#caption")!, link = root.querySelector('a[href="ref"]')!;
    enhanceAcademicPrint(root);
    const figure = root.querySelector("figure.academic-figure")!;
    expect(figure).not.toBeNull();
    expect(figure.querySelector("img")).toBe(image);
    expect(figure.querySelector("figcaption.academic-figure-caption #caption")).toBe(caption);
    expect(figure.querySelector('a[href="ref"]')).toBe(link);
    expect(root.querySelector("img")?.getAttribute("src")).toBe("img.png");
    expect(root.lastElementChild?.textContent).toBe("后续正文。");
  });

  it.each(["Figure 1 shows the result.", "Fig. 2 demonstrates the relationship.", "图1显示结果。", "图 3 显示结果。", "Figurative language", "Figure 2aesthetics"])("does not mistake prose for a caption: %s", (prose) => {
    const root = rootWith('<p><img src="x.png"></p><p></p>');
    root.lastElementChild!.textContent = prose;
    enhanceAcademicPrint(root);
    expect(root.querySelector("figure.academic-figure")).toBeNull();
    expect(root.lastElementChild?.textContent).toBe(prose);
  });

  it("accepts English captions and respects an existing figure/figcaption", () => {
    const root = rootWith('<figure><img src="x"><figcaption><em>Existing caption</em></figcaption></figure><p><img src="y"></p><p>Fig. 2a: Comparison of results</p>');
    enhanceAcademicPrint(root);
    const figures = root.querySelectorAll("figure.academic-figure");
    expect(figures).toHaveLength(2);
    expect(figures[0].querySelector("figcaption.academic-figure-caption em")?.textContent).toBe("Existing caption");
    expect(figures[1].querySelector("figcaption")?.textContent).toBe("Fig. 2a: Comparison of results");
  });

  it("marks adjacent table captions and preserves a table caption and existing footer cells", () => {
    const root = rootWith('<p>Table 2. Measurements</p><table><caption>Original caption</caption><thead><tr><th colspan="2">A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td><td>3</td></tr></tbody><tfoot><tr><td colspan="3">Totals</td></tr></tfoot></table>');
    const table = root.querySelector("table")!, caption = table.caption!, footer = table.tFoot!, total = footer.rows[0].cells[0];
    enhanceAcademicPrint(root);
    expect(root.querySelector("p.academic-table-caption")?.textContent).toBe("Table 2. Measurements");
    expect(table.caption).toBe(caption);
    expect(caption.classList.contains("academic-table-caption")).toBe(true);
    expect(table.tFoot).toBe(footer);
    expect(footer.rows[0].cells[0]).toBe(total);
    expect(total.textContent).toBe("Totals");
    const line = footer.querySelector<HTMLTableRowElement>("tr.academic-footer-line")!;
    expect(line.cells[0].colSpan).toBe(3);
    expect(line.getAttribute("aria-hidden")).toBe("true");
    expect(table.classList.contains("academic-figure")).toBe(false);
    enhanceAcademicPrint(root);
    expect(table.querySelectorAll("tfoot")).toHaveLength(1);
    expect(table.querySelectorAll("tr.academic-footer-line")).toHaveLength(1);
  });

  it("accounts for row spans and column spans when adding a repeating footer", () => {
    const root = rootWith('<table><tbody><tr><td rowspan="2" colspan="2">A</td><td>B</td></tr><tr><td colspan="2">C</td></tr></tbody></table>');
    enhanceAcademicPrint(root);
    const footer = root.querySelector<HTMLTableSectionElement>("tfoot.academic-table-footer")!;
    expect(footer.querySelector<HTMLTableCellElement>("tr.academic-footer-line td")?.colSpan).toBe(4);
    expect(root.querySelector('td[rowspan="2"]')?.getAttribute("colspan")).toBe("2");
  });

  it("only applies hanging indents to numbered entries in a references section", () => {
    const root = rootWith('<h2>正文</h2><p>[1] 正文引用</p><h2>参考文献</h2><p>[1] First <a href="https://example.com">link</a></p><p>未编号的说明</p><h3>期刊文章</h3><p>（2）第二条</p><ul><li>【3】第三条</li></ul><h2>附录</h2><p>[4] 后文</p>');
    const link = root.querySelector("a")!;
    enhanceAcademicPrint(root);
    expect(root.querySelectorAll(".academic-references")).toHaveLength(1);
    const references = Array.from(root.querySelectorAll(".academic-reference-entry"), (node) => node.textContent);
    expect(references).toEqual(["[1] First link", "（2）第二条", "【3】第三条"]);
    expect(root.querySelector("a")).toBe(link);
  });

  it("leaves math, non-caption prose and unassociated tables structurally intact", () => {
    const root = rootWith('<p>图 1 展示了方法。<span class="katex"><math><mi>x</mi></math></span></p><p>普通文本</p><table><tbody><tr><td>1</td></tr></tbody></table>');
    const math = root.querySelector("math")!, paragraph = root.querySelector("p")!;
    enhanceAcademicPrint(root);
    expect(root.querySelector("math")).toBe(math);
    expect(paragraph.classList.contains("academic-figure-caption")).toBe(false);
    expect(paragraph.classList.contains("academic-table-caption")).toBe(false);
  });
});

it("includes declared colgroup spans when choosing the footer width", () => {
  const root = rootWith('<table><colgroup><col span="2"><col span="2"></colgroup><tbody><tr><td>Only cell</td></tr></tbody></table>');
  enhanceAcademicPrint(root);
  expect(root.querySelector<HTMLTableCellElement>("tfoot .academic-footer-line td")?.colSpan).toBe(4);
  expect(root.querySelectorAll("col[span='2']")).toHaveLength(2);
});

it("promotes an all-TH Markdown first row into a repeatable table header", () => {
  const root = rootWith('<table><tbody><tr id="head"><th colspan="2">指标</th><th>单位</th></tr><tr><td>A</td><td>B</td><td>C</td></tr></tbody></table>');
  const table = root.querySelector("table")!, header = root.querySelector("#head")!;
  enhanceAcademicPrint(root);
  expect(table.tHead?.rows).toHaveLength(1);
  expect(table.tHead?.rows[0]).toBe(header);
  expect(table.tHead?.rows[0].cells[0].colSpan).toBe(2);
  expect(table.tBodies[0].rows).toHaveLength(1);
  expect(table.tFoot?.rows[0].cells[0].colSpan).toBe(3);
  enhanceAcademicPrint(root);
  expect(table.querySelectorAll("thead")).toHaveLength(1);
});

it("keeps existing table headers and skips rowspans that would cross row groups", () => {
  const root = rootWith('<table id="existing"><thead><tr><th>A</th></tr></thead><tbody><tr><th>B</th></tr></tbody></table><table id="spanning"><tbody><tr><th rowspan="2">X</th><th>Y</th></tr><tr><td>Z</td></tr></tbody></table>');
  const existing = root.querySelector<HTMLTableElement>("#existing")!, head = existing.tHead!;
  const spanning = root.querySelector<HTMLTableElement>("#spanning")!, first = spanning.tBodies[0].rows[0];
  enhanceAcademicPrint(root);
  expect(existing.tHead).toBe(head);
  expect(existing.tBodies[0].rows[0].cells[0].textContent).toBe("B");
  expect(spanning.tHead).toBeNull();
  expect(spanning.tBodies[0].rows[0]).toBe(first);
  expect(first.cells[0].rowSpan).toBe(2);
});

it("keeps an image caption that precedes the image in its original order", () => {
  const root = rootWith('<p id="caption">图 2.1 研究框架</p><p id="image"><a href="full"><img src="thumb"></a></p><p>正文</p>');
  const caption = root.querySelector("#caption")!, image = root.querySelector("#image")!;
  enhanceAcademicPrint(root);
  const figure = root.querySelector("figure.academic-figure")!;
  expect(figure.firstElementChild?.tagName).toBe("FIGCAPTION");
  expect(figure.querySelector("figcaption > #caption")).toBe(caption);
  expect(figure.lastElementChild).toBe(image);
  expect(root.lastElementChild?.textContent).toBe("正文");
});

it("adds a preceding caption to an existing figure without moving the image", () => {
  const root = rootWith('<p>Figure 1. Study design</p><figure><img src="x"></figure>');
  const image = root.querySelector("img")!;
  enhanceAcademicPrint(root);
  const figure = root.querySelector("figure.academic-figure")!;
  expect(figure.firstElementChild?.matches("figcaption.academic-figure-caption")).toBe(true);
  expect(figure.querySelector("img")).toBe(image);
});

it("marks a trailing table caption without binding it to the next paragraph", () => {
  const root = rootWith('<table><tbody><tr><td>value</td></tr></tbody></table><p id="caption">表 2. 统计结果</p><p id="after">接下来的内容</p>');
  const table = root.querySelector("table")!, caption = root.querySelector("#caption")!, after = root.querySelector("#after")!;
  enhanceAcademicPrint(root);
  expect(table.nextElementSibling).toBe(caption);
  expect(caption.nextElementSibling).toBe(after);
  expect(caption.classList.contains("academic-table-caption-after")).toBe(true);
  expect(caption.classList.contains("academic-table-caption")).toBe(false);
});

it("associates a table caption between two tables with the following table", () => {
  const root = rootWith('<table><tr><td>A</td></tr></table><p>表 2 结果</p><table><tr><td>B</td></tr></table>');
  enhanceAcademicPrint(root);
  const caption = root.querySelector("p")!;
  expect(caption.classList.contains("academic-table-caption")).toBe(true);
  expect(caption.classList.contains("academic-table-caption-after")).toBe(false);
});

it("promotes a directly created first table row without requiring tbody", () => {
  const root = rootWith("");
  const table = document.createElement("table"), row = document.createElement("tr"), cell = document.createElement("th");
  cell.textContent = "Name"; row.append(cell); table.append(row); root.append(table);
  enhanceAcademicPrint(root);
  expect(table.tHead?.rows[0]).toBe(row);
  expect(table.tHead?.rows[0].cells[0]).toBe(cell);
});

it("marks only the numbered caption label and keeps formatted numeric cells together", () => {
  const root = rootWith('<p><img src="x"></p><p><strong>图4-1 研究路线</strong></p>' +
    '<p><strong>表5-1 <a href="source">分类结果</a></strong></p>' +
    '<table><tr><td>说明</td><td><strong>94.66 ± 0.53</strong></td></tr></table>' +
    '<p id="inline">正文 <img src="inline"> 继续</p>');
  const link = root.querySelector("a");
  enhanceAcademicPrint(root);
  enhanceAcademicPrint(root);
  expect([...root.querySelectorAll(".academic-caption-label")].map((label) => label.textContent)).toEqual(["图4-1", "表5-1"]);
  expect(root.querySelector("figcaption > p")?.textContent).toBe("图4-1 研究路线");
  expect(root.querySelector("p.academic-table-caption")?.textContent).toBe("表5-1 分类结果");
  expect(root.querySelector("a")).toBe(link);
  expect([...root.querySelectorAll(".academic-table-number")].map((cell) => cell.textContent)).toEqual(["94.66 ± 0.53"]);
  expect(root.querySelector("#inline")?.classList.contains("academic-image-only")).toBe(false);
});
