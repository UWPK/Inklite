import { $prose } from "@milkdown/kit/utils";
import { Plugin, TextSelection } from "@milkdown/kit/prose/state";

const tools = [
  ["menu_mark_bold", "B", "加粗"],
  ["menu_mark_italic", "I", "斜体"],
  ["menu_mark_code", "</>", "行内代码"],
  ["menu_math_inline", "$", "行内公式"],
  ["menu_link", "链接", "添加或移除链接"],
  ["menu_copy_markdown", "紧凑复制", "复制为紧凑 Markdown"],
] as const;

export function selectionTools(run: (id: string) => void) {
  return $prose(() => new Plugin({
    view(view) {
      const area = view.dom.closest("#writing-area") ?? view.dom.parentElement!;
      const bar = document.createElement("div");
      bar.className = "desk-selection-tools";
      bar.setAttribute("role", "toolbar");
      bar.setAttribute("aria-label", "选区格式");
      bar.hidden = true;
      for (const [id, label, title] of tools) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.title = title;
        button.setAttribute("aria-label", title);
        button.addEventListener("mousedown", (event) => event.preventDefault());
        button.addEventListener("click", () => run(id));
        bar.append(button);
      }
      area.append(bar);
      let frame = 0;
      let selecting = false;
      const update = () => {
        const { selection } = view.state;
        const focused = view.hasFocus() || bar.contains(document.activeElement);
        if (!focused || view.composing || selecting || selection.empty || !(selection instanceof TextSelection)
          || area.closest("[inert]") || document.querySelector("dialog[open]")) {
          bar.hidden = true;
          return;
        }
        const start = view.coordsAtPos(selection.from);
        const end = view.coordsAtPos(selection.to, -1);
        const scroller = view.dom.closest("#editor")?.getBoundingClientRect();
        if (!scroller || end.bottom < scroller.top || start.top > scroller.bottom) {
          bar.hidden = true;
          return;
        }
        bar.hidden = false;
        const left = Math.max(scroller.left + 8, Math.min((start.left + end.left - bar.offsetWidth) / 2, scroller.right - bar.offsetWidth - 8));
        const top = start.top - bar.offsetHeight - 8;
        bar.style.left = `${left}px`;
        bar.style.top = `${top >= scroller.top ? top : Math.min(end.bottom + 8, scroller.bottom - bar.offsetHeight)}px`;
      };
      const schedule = () => {
        if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); });
      };
      const pointerDown = () => { selecting = true; bar.hidden = true; };
      const pointerUp = () => { selecting = false; schedule(); };
      view.dom.addEventListener("pointerdown", pointerDown);
      window.addEventListener("pointerup", pointerUp);
      window.addEventListener("pointercancel", pointerUp);
      window.addEventListener("scroll", schedule, true);
      window.addEventListener("resize", schedule);
      document.addEventListener("focusin", schedule);
      document.addEventListener("focusout", schedule);
      return {
        update: schedule,
        destroy() {
          cancelAnimationFrame(frame);
          view.dom.removeEventListener("pointerdown", pointerDown);
          window.removeEventListener("pointerup", pointerUp);
          window.removeEventListener("pointercancel", pointerUp);
          window.removeEventListener("scroll", schedule, true);
          window.removeEventListener("resize", schedule);
          document.removeEventListener("focusin", schedule);
          document.removeEventListener("focusout", schedule);
          bar.remove();
        },
      };
    },
  }));
}
