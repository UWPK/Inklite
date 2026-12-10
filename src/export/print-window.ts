import { invoke } from "@tauri-apps/api/core";
import "katex/dist/katex.min.css";

async function preparePrintDocument(): Promise<void> {
  let error: string | null = null;
  try {
    const html = await invoke<string>("take_print_document");
    const parsed = new DOMParser().parseFromString(html, "text/html");
    document.title = parsed.title;
    document.documentElement.lang = parsed.documentElement.lang;
    for (const name of ["data-academic-theme", "data-custom-theme"]) {
      const value = parsed.documentElement.getAttribute(name);
      if (value !== null) document.documentElement.setAttribute(name, value);
    }
    document.head.append(...parsed.head.querySelectorAll("style"));
    document.body.replaceChildren(...parsed.body.childNodes);

    document.body.getBoundingClientRect();
    await Promise.all([
      document.fonts.ready,
      ...Array.from(document.images, async (image) => {
        try {
          await image.decode();
        } catch {
          throw new Error(`无法加载 PDF 中的图片：${image.alt || image.getAttribute("src") || "未命名图片"}`);
        }
      }),
    ]);

    for (const table of document.querySelectorAll<HTMLTableElement>("#write table")) {
      const available = table.parentElement!.clientWidth;
      if (available === 0) continue;
      let width = table.offsetWidth;
      if (document.documentElement.hasAttribute("data-academic-theme")) {
        const { maxWidth, width: originalWidth } = table.style;
        table.classList.add("academic-table-unwrapped");
        table.style.maxWidth = "none";
        table.style.width = "max-content";
        const naturalWidth = Math.ceil(table.getBoundingClientRect().width);
        // Keep prose-heavy cells readable by allowing them to wrap before scaling.
        if (naturalWidth > available && available / naturalWidth >= 0.6) {
          width = naturalWidth;
          table.style.width = naturalWidth + "px";
        } else {
          table.classList.remove("academic-table-unwrapped");
          table.style.maxWidth = maxWidth;
          table.style.width = originalWidth;
        }
      }
      if (width > available) table.style.zoom = String(available / width);
    }
  } catch (cause) {
    error = String(cause);
  }
  await invoke("print_document_ready", { error });
}

void preparePrintDocument().catch(console.error);
