import { expect, it, vi } from "vitest";
import { buildPrintHtml } from "../src/export/academic-print";
import { academicTheme, externalThemes } from "../src/ui/academic-themes";

it("builds an isolated academic PDF document with math and source-relative images", async () => {
  const path = "E:/研究/开题报告.md";
  const resolveImage = vi.fn(async () => "http://asset.localhost/figure.png");
  const html = await buildPrintHtml(
    '<h1>开题报告</h1><p>公式 <span data-math="x^2">x^2</span></p>' +
    '<p><img src="E:/研究/figures/图一.png" alt="图一" onerror="bad()"></p><script>bad()</script>',
    { title: "开题报告", theme: "numbered", docPath: path, resolveImage },
  );
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.title).toBe("开题报告");
  expect(doc.documentElement.dataset.academicTheme).toBe("numbered");
  expect(doc.querySelector("#write math")).not.toBeNull();
  expect(doc.querySelector("script, [onerror]")).toBeNull();
  expect(doc.querySelector("img")?.getAttribute("src")).toBe("http://asset.localhost/figure.png");
  expect(resolveImage).toHaveBeenCalledWith(path, "figures/%E5%9B%BE%E4%B8%80.png");
  const style = doc.querySelector("style")!.textContent!;
  expect(style).toContain('font-family: "Times New Roman", SimSun');
  expect(style).toContain("595.32pt 841.92pt");
  expect(style).toContain("margin: 72pt 90pt");
  expect(style).toContain("line-height: 23.4pt");
  expect(style).toContain("text-indent: 2em");
});

it("keeps academic print independent of the interface font and uses built-in theme names", async () => {
  const html = await buildPrintHtml("<p>Test</p>", {
    title: "Font", theme: "official",
    docPath: null, resolveImage: vi.fn(),
  });
  expect(html).not.toContain("--app-ui-font-prefix");
  expect(academicTheme("academic-numbered.css")?.variant).toBe("numbered");
  expect(externalThemes(["academic.css", "whitey.css", "ACADEMIC-OFFICIAL.CSS"])).toEqual(["whitey.css"]);
});

it("renders TeX tags with KaTeX and preserves an already inlined SVG", async () => {
  const svg = "data:image/svg+xml;base64,PHN2Zy8+";
  const resolveImage = vi.fn();
  const html = await buildPrintHtml(
    '<div data-math="x^2 = y \\tag{13}"></div><p><img src="' + svg + '"></p>',
    { title: "公式和图", theme: "numbered", docPath: null, resolveImage },
  );
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.querySelector(".katex-display .katex-html > .tag")?.textContent).toBe("(13)");
  expect(doc.querySelector(".katex-mathml math")).not.toBeNull();
  expect(doc.querySelector("img")?.getAttribute("src")).toBe(svg);
  expect(resolveImage).not.toHaveBeenCalled();
});

it("restores paired superscript markup only in the academic print copy", async () => {
  const html = await buildPrintHtml(
    '<p>PI<span data-type="html" data-value="&lt;sup&gt;">&lt;sup&gt;</span>' +
      '<b>2</b><span data-type="html" data-value="&lt;/sup&gt;">&lt;/sup&gt;</span>Net</p>' +
      '<p><span data-type="html" data-value="&lt;sub&gt;">&lt;sub&gt;</span>孤立标记</p>',
    { title: "上标", theme: "academic", docPath: null, resolveImage: vi.fn() },
  );
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.querySelector("sup b")?.textContent).toBe("2");
  expect(doc.querySelector("#write p")?.textContent).toBe("PI2Net");
  expect(doc.querySelector("sub")).toBeNull();
});

it("prints an ordinary document without the academic indent or numbering", async () => {
  const html = await buildPrintHtml("<h2>正文</h2><p>顶格正文</p>", {
    title: "普通主题", docPath: null, resolveImage: vi.fn(),
  });
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.documentElement.hasAttribute("data-academic-theme")).toBe(false);
  const css = doc.querySelector("style")!.textContent!;
  expect(css).toContain("margin: 72pt 90pt");
  expect(css).not.toContain("text-indent");
  expect(css).not.toContain("counter-increment: academic");
});

it("uses the selected custom theme CSS in the isolated print document", async () => {
  const html = await buildPrintHtml("<p>正文</p>", {
    title: "自定义 CSS", themeCss: "#write p { text-indent: 1.25em } /* </style> */",
    docPath: null, resolveImage: vi.fn(),
  });
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.documentElement.hasAttribute("data-custom-theme")).toBe(true);
  expect(doc.documentElement.hasAttribute("data-academic-theme")).toBe(false);
  const css = doc.querySelector("style")!.textContent!;
  expect(css).toContain("text-indent: 1.25em");
  expect(css).not.toContain("text-indent: 2em");
  expect(css).toContain("\\3c /style");
});

it("uses custom margins and the resulting table measure only for academic PDF themes", async () => {
  const options = {
    title: "页边距", docPath: null, resolveImage: vi.fn(),
    margins: { top: 54, right: 108, bottom: 45, left: 54 },
  };
  const academic = await buildPrintHtml("<p>正文</p>", { ...options, theme: "official" });
  expect(academic).toContain("@page { margin: 54pt 108pt 45pt 54pt; }");
  expect(academic).toContain("max-width: 433.32pt");
  const ordinary = await buildPrintHtml("<p>正文</p>", options);
  expect(ordinary).toContain("margin: 72pt 90pt");
  expect(ordinary).not.toContain("margin: 54pt 108pt");
});
