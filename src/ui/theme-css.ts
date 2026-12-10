import type { ColorScheme } from "./theme";

/** Keep document themes inside the editor. Local imports are expanded before this step. */
export function scopeThemeCss(css: string): string {
  if (!css) return "";
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  function scoped(rule: CSSRule): string {
    if (rule instanceof CSSStyleRule) {
      rule.selectorText = rule.selectorText
        .replace(/(^|,\s*)(?:html\s+body|:root|html|body)(?![\w-])/gi, "$1:scope");
      return "@scope (#editor) { " + rule.cssText + " }";
    }
    if (rule instanceof CSSMediaRule || rule instanceof CSSSupportsRule) {
      const firstBrace = rule.cssText.indexOf("{");
      return rule.cssText.slice(0, firstBrace) + "{ " + [...rule.cssRules].map(scoped).join("\n") + " }";
    }
    if (/^@(?:font-face|keyframes|-webkit-keyframes|font-feature-values)\b/i.test(rule.cssText)) return rule.cssText;
    return "@scope (#editor) { " + rule.cssText + " }";
  }
  return [...sheet.cssRules].map(scoped).join("\n");
}

export function themeCanvas(scopedCss: string): { color: string; scheme: ColorScheme } | undefined {
  const host = document.createElement("div");
  host.hidden = true;
  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = "#editor { background-color: var(--bg-color, var(--desk-canvas-background, transparent)); }\n" + scopedCss;
  const editor = document.createElement("main");
  editor.id = "editor";
  const write = document.createElement("div");
  write.id = "write";
  editor.append(write);
  shadow.append(style, editor);
  document.body.append(host);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    for (const element of [write, editor]) {
      const color = getComputedStyle(element).backgroundColor;
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = "transparent";
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, alpha] = context.getImageData(0, 0, 1, 1).data;
      if (alpha >= 230) {
        const luminance = .2126 * r + .7152 * g + .0722 * b;
        return { color, scheme: luminance < 128 ? "dark" : "light" };
      }
    }
  } finally {
    host.remove();
  }
}
