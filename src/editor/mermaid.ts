let serial = 0;
let queue = Promise.resolve();
let palette: boolean | undefined;

// Mermaid has global configuration. Serialize previews and exports so a dark
// editor cannot change the palette midway through a print render.
export function diagramUrl(source: string, dark: boolean): Promise<string> {
  const task = queue.then(async () => {
    const { default: mermaid } = await import("mermaid");
    if (palette !== dark) {
      mermaid.initialize({
        startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true,
        theme: dark ? "dark" : "default", htmlLabels: false,
        flowchart: { htmlLabels: false },
      });
      palette = dark;
    }
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:-10000px;top:0;width:960px;visibility:hidden";
    document.body.append(host);
    try {
      const { svg } = await mermaid.render("inkliteDiagram" + ++serial, source, host);
      // Use an image context, including in exported files. No live SVG handlers.
      // Standalone SVG images otherwise default to a 300px browser viewport.
      const bounds = /<svg\b[^>]*\bviewBox="([^"]+)"/.exec(svg)?.[1].split(/\s+/).map(Number);
      const sized = bounds && bounds[2] > 0 && bounds[3] > 0
        ? svg.replace(/^<svg\b[^>]*>/, tag => tag.replace('width="100%"', 'width="' + Math.ceil(bounds[2]) + '"'))
        : svg;
      const bytes = new TextEncoder().encode(sized);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      }
      return "data:image/svg+xml;base64," + btoa(binary);
    } finally {
      host.remove();
    }
  });
  queue = task.then(() => {}, () => {});
  return task;
}

export async function renderExportDiagrams(root: HTMLElement | DocumentFragment, dark = false): Promise<void> {
  for (const pre of root.querySelectorAll("pre")) {
    const code = pre.querySelector("code");
    if (!pre.matches('[data-language="mermaid" i], [language="mermaid" i], .language-mermaid')
      && !code?.matches('[data-language="mermaid" i], [class~="language-mermaid" i]')) continue;
    const source = (code ?? pre).textContent ?? "";
    if (!source.trim()) continue;
    try {
      const image = root.ownerDocument.createElement("img");
      image.src = await diagramUrl(source, dark);
      image.alt = "Mermaid";
      image.style.cssText = "display:block;margin:1em auto;max-width:100%;max-height:85vh;break-inside:avoid";
      pre.replaceWith(image);
    } catch {
      // Keep the complete original code if an individual diagram is invalid.
    }
  }
}

export function diagramPreview(dom: HTMLElement, pre: HTMLElement, edit: () => void) {
  const preview = document.createElement("button");
  preview.type = "button";
  preview.contentEditable = "false";
  preview.className = "desk-diagram";
  preview.title = "点击编辑 Mermaid 源码";
  preview.hidden = true;
  dom.append(preview);
  let version = 0;
  let source = "";
  let editing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const theme = new MutationObserver(() => refresh());
  const outside = (event: Event) => {
    if (!dom.contains(event.target as Node)) finish();
  };
  function finish() {
    document.removeEventListener("pointerdown", outside, true);
    editing = false;
    refresh();
  }
  function refresh() {
    clearTimeout(timer);
    const ticket = ++version;
    if (!source.trim() || editing) {
      preview.hidden = true;
      pre.hidden = false;
      return;
    }
    timer = setTimeout(async () => {
      try {
        const image = document.createElement("img");
        image.alt = "Mermaid";
        image.src = await diagramUrl(source, document.documentElement.dataset.theme === "dark");
        if (version !== ticket) return;
        preview.replaceChildren(image);
      } catch (error) {
        if (version !== ticket) return;
        preview.textContent = "Mermaid 解析失败，点击修改\n" + String(error).slice(0, 400);
      }
      preview.hidden = false;
      pre.hidden = true;
    }, 100);
  }
  function begin() {
    editing = true;
    document.addEventListener("pointerdown", outside, true);
    refresh();
  }
  preview.addEventListener("click", () => {
    begin();
    edit();
  });
  const selectionChanged = () => {
    if (!dom.closest(".ProseMirror")?.matches(":focus")) return;
    const selection = document.getSelection();
    if (!selection?.isCollapsed) return;
    if (pre.contains(selection.anchorNode)) {
      if (!editing && pre.hidden) begin();
    } else if (editing) finish();
  };
  document.addEventListener("selectionchange", selectionChanged);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-academic-theme"] });
  return {
    preview,
    update(value: string) {
      source = value;
      refresh();
    },
    destroy() {
      version++;
      clearTimeout(timer);
      theme.disconnect();
      document.removeEventListener("selectionchange", selectionChanged);
      document.removeEventListener("pointerdown", outside, true);
      preview.remove();
      pre.hidden = false;
    },
  };
}
