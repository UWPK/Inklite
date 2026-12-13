import { renderExportDiagrams } from "../editor/mermaid";
import katex from "katex";
import { sanitizePrintHtml } from "../sanitize";
import type { AcademicVariant } from "../ui/academic-themes";
import { enhanceAcademicPrint } from "./academic-dom";
import { a4, validPdfMargins, type PdfMargins } from "./pdf-margins";
import printCss from "./print.css?raw";
import academicCss from "./academic-print.css?raw";
import numberingCss from "../styles/academic-numbering.css?raw";

interface PrintOptions {
  title: string;
  theme?: AcademicVariant;
  margins?: PdfMargins;
  themeCss?: string;
  docPath: string | null;
  resolveImage(path: string, src: string): Promise<string>;
}

// Some Word/Typora notes use absolute paths for images inside their own folder.
// Treat those as relative to the source so they use the existing asset checks.
function relativeImage(src: string, docPath: string): string {
  const original = docPath.replace(/\\/g, "/");
  const folder = original.slice(0, original.lastIndexOf("/") + 1);
  let decoded: string;
  try {
    decoded = decodeURIComponent(src).replace(/\\/g, "/").replace(/^file:\/\/\/(?=[A-Za-z]:\/)/i, "");
  } catch {
    return src;
  }
  const sameFolder = /^[A-Za-z]:\//.test(original)
    ? decoded.toLowerCase().startsWith(folder.toLowerCase())
    : decoded.startsWith(folder);
  return folder && sameFolder ? decoded.slice(folder.length).split("/").map(encodeURIComponent).join("/") : src;
}

async function resolveImages(root: HTMLElement, options: PrintOptions): Promise<void> {
  const resolved = new Map<string, Promise<string>>();
  await Promise.all([...root.querySelectorAll("img")].map(async (image) => {
    const src = image.getAttribute("src")?.trim();
    if (!src) {
      image.replaceWith(image.ownerDocument.createTextNode(image.alt));
      return;
    }
    if (/^https?:\/\//i.test(src) || /^data:image\/(?:png|jpeg|gif|webp|bmp|svg\+xml);base64,/i.test(src)) return;
    if (!options.docPath) throw new Error("请先保存文档，再导出其中的本地图片。");
    const relative = relativeImage(src, options.docPath);
    let pending = resolved.get(relative);
    if (!pending) {
      pending = options.resolveImage(options.docPath, relative);
      resolved.set(relative, pending);
    }
    try {
      image.setAttribute("src", await pending);
    } catch {
      throw new Error(`无法读取 PDF 中的图片：${image.alt || src}`);
    }
  }));
}

// The Markdown editor keeps raw HTML inert. Promote only paired script tags in the print copy.
function restoreScriptTags(root: HTMLElement): void {
  const stacks = new Map<ParentNode, { token: Element; name: string }[]>();
  for (const token of root.querySelectorAll("span[data-type='html'][data-value]")) {
    const tag = /^<(\/?)(sup|sub)>$/i.exec(token.getAttribute("data-value") ?? "");
    if (!tag || !token.parentNode) continue;
    const parent = token.parentNode;
    const name = tag[2].toLowerCase();
    const stack = stacks.get(parent) ?? [];
    if (!tag[1]) {
      stack.push({ token, name });
      stacks.set(parent, stack);
      continue;
    }
    const open = stack[stack.length - 1];
    if (!open || open.name !== name) continue;
    stack.pop();
    const range = root.ownerDocument.createRange();
    range.setStartAfter(open.token);
    range.setEndBefore(token);
    const script = root.ownerDocument.createElement(name);
    script.append(range.extractContents());
    open.token.replaceWith(script);
    token.remove();
  }
}

export async function buildPrintHtml(raw: string, options: PrintOptions): Promise<string> {
  const parsed = new DOMParser().parseFromString(raw, "text/html");
  restoreScriptTags(parsed.body);
  for (const pre of parsed.body.querySelectorAll('pre[data-language="mermaid" i],pre[language="mermaid" i]')) {
    pre.classList.add("language-mermaid");
  }
  for (const cell of parsed.body.querySelectorAll<HTMLElement>("td, th")) {
    const alignment = cell.style.textAlign;
    if (/^(?:left|center|right)$/.test(alignment)) cell.setAttribute("align", alignment);
  }
  await resolveImages(parsed.body, options);

  const print = document.implementation.createHTMLDocument(options.title);
  print.documentElement.lang = "zh-CN";
  if (options.theme) print.documentElement.dataset.academicTheme = options.theme;
  else if (options.themeCss) print.documentElement.dataset.customTheme = "";
  const style = print.createElement("style");
  const themeCss = options.theme ? academicCss + numberingCss : options.themeCss ?? "";
  style.textContent = printCss + themeCss.replace(/<(?=\/style)/gi, "\\3c ");
  if (options.theme && options.margins) {
    if (!validPdfMargins(options.margins)) throw new Error("页边距过宽，请为 A4 正文留出空间。");
    const { top, right, bottom, left } = options.margins;
    const marginCss = [top, right, bottom, left].map((value) => value + "pt").join(" ");
    const contentWidth = a4.width - left - right;
    style.textContent += "\n@page { margin: " + marginCss + "; }\n"
      + "@media screen { #write { max-width: " + contentWidth.toFixed(2) + "pt; } }";
  }
  print.head.append(style);
  const root = print.createElement("main");
  root.id = "write";
  root.innerHTML = sanitizePrintHtml(parsed.body.innerHTML);
  print.body.append(root);

  for (const math of root.querySelectorAll<HTMLElement>("[data-math]")) {
    const value = math.dataset.math ?? "";
    const displayMode = math.tagName === "DIV";
    math.removeAttribute("data-math");
    math.className = displayMode ? "desk-math-block" : "desk-math-inline";
    katex.render(value, math, { displayMode, output: "htmlAndMathml", throwOnError: false, trust: false });
  }

  await renderExportDiagrams(root);
  if (options.theme) enhanceAcademicPrint(root);
  return "<!doctype html>" + print.documentElement.outerHTML;
}
