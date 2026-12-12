import { academicThemes, externalThemeScheme } from "./academic-themes";
import "./app-menu.css";

export interface AppMenuOptions {
  onAction(id: string): void;
  getRecent(): readonly string[];
  getThemes(): readonly string[];
  getThemeScheme?(name: string): "light" | "dark";
  getChecks(): Readonly<Record<string, boolean>>;
  showThemePdf?: boolean;
}

type Item = { id: string; label: string; shortcut?: string; checked?: boolean; disabled?: boolean; title?: string }
  | { label: string; children: Item[] }
  | "separator";

type MenuDefinition = { label: string; access: string; alternateAccess?: string; items: Item[] };
type OpenPanel = { el: HTMLElement; anchor: HTMLElement; parent?: HTMLButtonElement };

/** Application menu bar. The supplied getters are read each time a menu opens. */
export class AppMenu {
  private readonly buttons: HTMLButtonElement[] = [];
  private readonly panels: OpenPanel[] = [];
  private current = -1;
  private lastExternalFocus: HTMLElement | null = null;
  private restoreFocus: HTMLElement | null = null;

  constructor(private readonly container: HTMLElement, private readonly options: AppMenuOptions) {
    container.classList.add("desk-app-menu");
    container.setAttribute("role", "menubar");
    container.setAttribute("aria-label", "应用菜单");
    for (const [index, menu] of this.definitions().entries()) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "desk-app-menu-trigger";
      button.textContent = menu.label;
      const accessKeys = [menu.access, menu.alternateAccess].filter((key): key is string => Boolean(key))
        .map((key) => `Alt+${key.toUpperCase()}`);
      button.title = `${menu.label}（${accessKeys.join(" / ")}）`;
      button.setAttribute("role", "menuitem");
      button.setAttribute("aria-haspopup", "menu");
      button.setAttribute("aria-expanded", "false");
      button.setAttribute("aria-keyshortcuts", accessKeys.join(" "));
      button.tabIndex = index === 0 ? 0 : -1;
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", () => {
        if (this.current === index) this.close(true);
        else this.openTop(index, true);
      });
      button.addEventListener("pointerenter", () => { if (this.current >= 0 && this.current !== index) this.openTop(index, true); });
      button.addEventListener("keydown", (event) => this.onTriggerKey(event, index));
      container.append(button);
      this.buttons.push(button);
    }
    document.addEventListener("keydown", this.onGlobalKey, true);
    document.addEventListener("pointerdown", this.onOutside, true);
    document.addEventListener("focusin", this.onFocusIn, true);
    window.addEventListener("resize", this.reposition);
    window.addEventListener("scroll", this.reposition, true);
  }

  /** Refresh dynamic entries and checkmarks if the menu is currently open. */
  refresh(): void {
    if (this.current >= 0) this.openTop(this.current, true);
  }

  dismiss(): void {
    this.close(false);
  }

  private isBlocked(): boolean {
    return this.container.inert || Boolean(document.querySelector("dialog[open], .desk-table-dialog"));
  }

  destroy(): void {
    this.close(false);
    document.removeEventListener("keydown", this.onGlobalKey, true);
    document.removeEventListener("pointerdown", this.onOutside, true);
    document.removeEventListener("focusin", this.onFocusIn, true);
    window.removeEventListener("resize", this.reposition);
    window.removeEventListener("scroll", this.reposition, true);
    this.buttons.forEach((button) => button.remove());
    this.buttons.length = 0;
  }

  private definitions(): MenuDefinition[] {
    const checks = this.options.getChecks();
    const check = (id: string, label: string, shortcut?: string): Item => ({ id, label, shortcut, checked: Boolean(checks[id]) });
    const recent = this.options.getRecent();
    const themes = this.options.getThemes();
    const themeGroups: Item[] = (["light", "dark"] as const).flatMap((scheme) => {
      const children = themes.flatMap((name, i) => (this.options.getThemeScheme?.(name) ?? externalThemeScheme(name)) === scheme
        ? [check("menu_theme_" + i, name.replace(/\.css$/i, ""))] : []);
      return children.length ? [{ label: scheme === "light" ? "Light Themes" : "Dark Themes", children }] : [];
    });
    const format = (id: string, label: string, shortcut?: string): Item => ({
      id, label, shortcut,
      disabled: Boolean(checks.menu_source && (checks.menu_html_document || !/^menu_(?:heading_[1-6]|mark_bold|mark_italic)$/.test(id))),
    });
    return [
      { label: "文件", access: "f", items: [
        { id: "menu_new", label: "新建", shortcut: "Ctrl+N" },
        { id: "menu_open", label: "打开文件…", shortcut: "Ctrl+O" },
        { id: "menu_open_folder", label: "打开文件夹…", shortcut: "Ctrl+Shift+O" },
        { id: "menu_quick_open", label: "快速打开…", shortcut: "Ctrl+P" },
        { label: "最近打开", children: recent.length ? [
          ...recent.map((path, i): Item => ({ id: `menu_recent_${i}`, label: path.split(/[\\/]/).pop() || path, title: path })),
          "separator", { id: "menu_recent_clear", label: "清除最近记录" },
        ] : [{ id: "menu_recent_none", label: "暂无最近文件", disabled: true }] },
        "separator",
        { id: "menu_save", label: "保存", shortcut: "Ctrl+S" },
        { id: "menu_save_as", label: "另存为…", shortcut: "Ctrl+Shift+S" },
        { id: "menu_save_all", label: "全部保存", shortcut: "Ctrl+Alt+S" },
        { id: "menu_close_document", label: "关闭当前文档", shortcut: "Ctrl+W" },
        { label: "导出", children: [
          ...(this.options.showThemePdf ? [{ id: "menu_export_theme_pdf", label: "PDF（主题直出）…", disabled: Boolean(checks.menu_html_document) }] : []),
          { id: "menu_pandoc_pdf-typst", label: "PDF (Typst)…" },
          { id: "menu_pandoc_pdf-xelatex", label: "PDF (XeLaTeX)…" },
          { id: "menu_pandoc_latex-source", label: "LaTeX 源码…" },
          { id: "menu_pandoc_docx-standard", label: "Word…" },
          "separator", { id: "menu_export_html", label: "HTML…" },
          { id: "menu_export_rtf", label: "RTF…" },
          { id: "menu_open_pandoc_profiles", label: "打开导出配置目录" },
        ] },
        "separator", { id: "menu_preferences", label: "偏好设置…", shortcut: "Ctrl+," },
        { id: "menu_exit", label: "退出" },
      ] },
      { label: "编辑", access: "e", items: [
        { id: "menu_undo", label: "撤销", shortcut: "Ctrl+Z" },
        { id: "menu_redo", label: "重做", shortcut: "Ctrl+Shift+Z" }, "separator",
        { id: "menu_cut", label: "剪切", shortcut: "Ctrl+X" },
        { id: "menu_copy", label: "复制", shortcut: "Ctrl+C" },
        { id: "menu_copy_markdown", label: "复制为紧凑 Markdown", shortcut: "Ctrl+Shift+C", disabled: Boolean(checks.menu_source && checks.menu_html_document) },
        { id: "menu_paste", label: "智能粘贴", shortcut: "Ctrl+V" },
        { id: "menu_paste_markdown", label: "粘贴为 Markdown" },
        { id: "menu_paste_plain", label: "粘贴为纯文本" },
        { id: "menu_select_all", label: "全选", shortcut: "Ctrl+A" }, "separator",
        { id: "menu_find", label: "查找与替换…", shortcut: "Ctrl+F" },
        { id: "menu_image_settings", label: "图片上传设置…" },
      ] },
      { label: "排版", access: "p", alternateAccess: "o", items: [
        ...(checks.menu_source && !checks.menu_html_document ? [
          { id: "menu_source_add_spaces", label: "添加中英文空格" },
          { id: "menu_source_remove_spaces", label: "去除中英文空格" },
          { id: "menu_source_remove_blanks", label: "清理多余空行（保留 Markdown 结构）" },
          "separator" as const,
        ] : []),
        format("menu_paragraph", "正文"),
        { label: "标题", children: Array.from({ length: 6 }, (_, i) => format(`menu_heading_${i + 1}`, `标题 ${i + 1}`, `Ctrl+${i + 1}`)) },
        "separator",
        format("menu_blockquote", "引用"),
        format("menu_bullet_list", "无序列表"),
        format("menu_ordered_list", "有序列表"),
        format("menu_task_list", "任务列表"),
        "separator",
        format("menu_table", "插入表格…", "Ctrl+T"),
        format("menu_code_block", "代码块"),
        format("menu_math_block", "公式块"),
        format("menu_horizontal_rule", "分隔线"),
        "separator", {
          id: "menu_document_metadata",
          label: checks.menu_has_metadata ? "编辑文档元数据…" : "添加 YAML 元数据…",
          disabled: Boolean(checks.menu_source || checks.menu_html_document),
        },
        "separator",
        format("menu_mark_bold", "加粗", "Ctrl+B"),
        format("menu_mark_italic", "斜体", "Ctrl+I"),
        format("menu_mark_strike", "删除线"),
        format("menu_mark_code", "行内代码"),
        format("menu_math_inline", "行内公式"),
        format("menu_link", "链接…"),
        "separator", format("menu_clear_format", "清除格式"),
      ] },
      { label: "视图", access: "v", items: [
        check("menu_toggle_sidebar", "文件侧栏", "Ctrl+\\"),
        check("menu_toggle_outline", "大纲", "Ctrl+Shift+\\"),
        check("menu_toggle_history", "历史版本"),
        check("menu_source", "源代码模式", "Ctrl+/"),
        check("menu_focus", "专注模式", "F8"),
        check("menu_typewriter", "打字机模式", "F9"),
        check("menu_toggle_autosave", "自动保存"), "separator",
        { id: "menu_zoom_in", label: "放大", shortcut: "Ctrl++" },
        { id: "menu_zoom_out", label: "缩小", shortcut: "Ctrl+-" },
        { id: "menu_zoom_reset", label: "重置缩放", shortcut: "Ctrl+0" },
      ] },
      { label: "主题", access: "t", items: [
        check("menu_theme_default", "Inklite"),
        ...academicThemes.map(({ action, label }) => check(action, label)),
        ...(themeGroups.length ? ["separator" as const, ...themeGroups] : []),
        "separator", { id: "menu_open_themes", label: "打开主题目录" },
        { id: "menu_refresh_themes", label: "刷新主题列表" },
      ] },
      { label: "帮助", access: "h", items: [
        { id: "menu_shortcuts", label: "快捷键速查" },
        { id: "menu_pandoc_environment", label: "检查 Pandoc 环境" }, "separator",
        { id: "menu_about", label: "关于 Inklite" },
      ] },
    ];
  }

  private openTop(index: number, focus: boolean): void {
    if (this.isBlocked()) return;
    if (this.current < 0) this.restoreFocus = this.lastExternalFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    this.clearPanels();
    this.current = (index + this.buttons.length) % this.buttons.length;
    this.buttons.forEach((button, i) => {
      button.setAttribute("aria-expanded", String(i === this.current));
      button.tabIndex = i === this.current ? 0 : -1;
    });
    const definition = this.definitions()[this.current];
    this.showPanel(definition.items, this.buttons[this.current], undefined, focus);
  }

  private showPanel(items: Item[], anchor: HTMLElement, parent: HTMLButtonElement | undefined, focus: boolean): void {
    const el = document.createElement("div");
    el.className = "desk-app-menu-panel";
    el.setAttribute("role", "menu");
    el.setAttribute("aria-label", parent?.textContent?.trim() || anchor.textContent?.trim() || "菜单");
    for (const item of items) {
      if (item === "separator") {
        const separator = document.createElement("div"); separator.className = "desk-app-menu-separator"; separator.setAttribute("role", "separator"); el.append(separator); continue;
      }
      const button = document.createElement("button");
      button.type = "button"; button.className = "desk-app-menu-item";
      button.tabIndex = -1;
      const child = "children" in item;
      button.setAttribute("role", !child && item.checked !== undefined ? "menuitemcheckbox" : "menuitem");
      if (!child && item.checked !== undefined) button.setAttribute("aria-checked", String(item.checked));
      if (child) { button.setAttribute("aria-haspopup", "menu"); button.setAttribute("aria-expanded", "false"); }
      if (!child && item.disabled) button.setAttribute("aria-disabled", "true");
      if (!child && item.title) button.title = item.title;
      const tick = document.createElement("span"); tick.className = "desk-app-menu-check"; tick.setAttribute("aria-hidden", "true"); tick.textContent = !child && item.checked ? "✓" : "";
      const label = document.createElement("span"); label.className = "desk-app-menu-label"; label.textContent = item.label;
      const suffix = document.createElement("span"); suffix.className = "desk-app-menu-suffix"; suffix.setAttribute("aria-hidden", "true"); suffix.textContent = child ? "›" : item.shortcut ?? "";
      button.append(tick, label, suffix);
      button.addEventListener("pointerenter", () => {
        button.focus({ preventScroll: true });
        if (child) this.openSubmenu(button, item.children, false);
        else if (!parent) this.clearSubmenu();
      });
      button.addEventListener("click", () => {
        if (child) this.openSubmenu(button, item.children, true);
        else if (!item.disabled) { this.close(true); this.options.onAction(item.id); }
      });
      button.addEventListener("keydown", (event) => this.onItemKey(event, button, item, parent));
      el.append(button);
    }
    document.body.append(el);
    this.panels.push({ el, anchor, parent });
    this.position(this.panels[this.panels.length - 1]);
    if (focus) this.focusItem(el, 0);
  }

  private openSubmenu(parent: HTMLButtonElement, items: Item[], focus: boolean): void {
    const current = this.panels[1];
    if (current?.parent === parent) { if (focus) this.focusItem(current.el, 0); return; }
    this.clearSubmenu();
    parent.setAttribute("aria-expanded", "true");
    this.showPanel(items, parent, parent, focus);
  }

  private clearSubmenu(): void {
    while (this.panels.length > 1) {
      const panel = this.panels.pop()!;
      panel.parent?.setAttribute("aria-expanded", "false");
      panel.el.remove();
    }
  }

  private clearPanels(): void {
    while (this.panels.length) this.panels.pop()!.el.remove();
  }

  private close(restore: boolean): void {
    this.clearPanels();
    this.current = -1;
    this.buttons.forEach((button, i) => { button.setAttribute("aria-expanded", "false"); button.tabIndex = i === 0 ? 0 : -1; });
    const target = this.restoreFocus;
    this.restoreFocus = null;
    if (restore && target?.isConnected) target.focus({ preventScroll: true });
  }

  private focusItem(panel: HTMLElement, index: number): void {
    const items = Array.from(panel.querySelectorAll<HTMLButtonElement>(":scope > button:not(:disabled)"));
    if (items.length) items[(index + items.length) % items.length].focus();
  }

  private onItemKey(event: KeyboardEvent, button: HTMLButtonElement, item: Exclude<Item, "separator">, parent?: HTMLButtonElement): void {
    const panel = button.parentElement!;
    const items = Array.from(panel.querySelectorAll<HTMLButtonElement>(":scope > button:not(:disabled)"));
    const index = items.indexOf(button);
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : index + (event.key === "ArrowDown" ? 1 : -1);
      this.focusItem(panel, next);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault(); button.click();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      if ("children" in item) this.openSubmenu(button, item.children, true);
      else if (!parent) this.openTop(this.current + 1, true);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (parent) { this.clearSubmenu(); parent.focus(); }
      else this.openTop(this.current - 1, true);
    } else if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation();
      if (parent) { this.clearSubmenu(); parent.focus(); } else this.close(true);
    } else if (event.key === "Tab") {
      this.close(false);
    }
  }

  private onTriggerKey(event: KeyboardEvent, index: number): void {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") { event.preventDefault(); this.openTop(index, true); }
    else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const next = (index + (event.key === "ArrowRight" ? 1 : -1) + this.buttons.length) % this.buttons.length;
      if (this.current >= 0) this.openTop(next, true); else { this.buttons[index].tabIndex = -1; this.buttons[next].tabIndex = 0; this.buttons[next].focus(); }
    } else if (event.key === "Escape" && this.current >= 0) { event.preventDefault(); this.close(true); }
  }

  private readonly onGlobalKey = (event: KeyboardEvent): void => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.repeat || this.isBlocked()) return;
    const key = event.key.toLowerCase();
    const index = this.definitions().findIndex((menu) => menu.access === key || menu.alternateAccess === key);
    if (index >= 0) { event.preventDefault(); event.stopPropagation(); this.openTop(index, true); }
  };

  private readonly onOutside = (event: PointerEvent): void => {
    const target = event.target as Node;
    if (this.current >= 0 && !this.container.contains(target) && !this.panels.some((panel) => panel.el.contains(target))) this.close(false);
  };

  private readonly onFocusIn = (event: FocusEvent): void => {
    const target = event.target;
    if (target instanceof HTMLElement && !this.container.contains(target) && !this.panels.some((panel) => panel.el.contains(target))) this.lastExternalFocus = target;
  };

  private readonly reposition = (): void => { for (const panel of this.panels) this.position(panel); };

  private position(panel: OpenPanel): void {
    const rect = panel.anchor.getBoundingClientRect();
    const width = panel.el.offsetWidth;
    const height = panel.el.offsetHeight;
    const margin = 6;
    const maxX = Math.max(margin, window.innerWidth - width - margin);
    const maxY = Math.max(margin, window.innerHeight - height - margin);
    const x = panel.parent ? (rect.right + width + margin <= window.innerWidth ? rect.right - 2 : rect.left - width + 2) : rect.left;
    const y = panel.parent ? rect.top : (rect.bottom + height + margin <= window.innerHeight ? rect.bottom + 2 : rect.top - height - 2);
    panel.el.style.left = `${Math.max(margin, Math.min(x, maxX))}px`;
    panel.el.style.top = `${Math.max(margin, Math.min(y, maxY))}px`;
  }
}
