import { academicMarginFields, academicPdfMargins, type AcademicMarginField, type DeskPreferences } from "./desk-preferences";
import { cmToMargin, marginToCm, validPdfMargins, wordMargins } from "../export/pdf-margins";
import type { ColorScheme } from "./theme";
import type { ExportToolPaths } from "../desk-ipc";

type PathField = "pandocPath" | "typstPath" | "xelatexPath" | "picgoPath";
export type PreferencesCategory = "文件" | "编辑器" | "图像" | "Markdown" | "导出" | "外观";
const marginFields = Object.keys(academicMarginFields) as AcademicMarginField[];
function isMarginField(name: keyof DeskPreferences): name is AcademicMarginField {
  return marginFields.includes(name as AcademicMarginField);
}
export interface PreferencesPageOptions {
  onSave(preferences: DeskPreferences, field: keyof DeskPreferences): void | false;
  onClose(): void;
  onCheckEnvironment(draft: DeskPreferences): Promise<string>;
  onTestPicGo(draft: DeskPreferences): Promise<string>;
  onLoadExportPaths?(): Promise<ExportToolPaths>;
  onOpenThemeDirectory(): Promise<void>;
  onChooseBackground?(scheme: ColorScheme): Promise<string | null>;
  onClearBackground?(scheme: ColorScheme): Promise<string>;
  onChoosePath?(field: PathField, current: string): Promise<string | null>;
}

export function createPreferencesPage(options: PreferencesPageOptions) {
  const element = document.createElement("section");
  element.className = "preferences-page";
  element.hidden = true;
  element.setAttribute("aria-label", "偏好设置");
  element.innerHTML = `
    <header class="preferences-header"><div><span class="preferences-eyebrow">Inklite</span><h1>偏好设置</h1></div><button type="button" class="preferences-close" aria-label="关闭偏好设置"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button></header>
    <div class="preferences-layout">
      <aside class="preferences-sidebar"><label class="preferences-search"><span class="preferences-sr-only">查找设置</span><input type="search" placeholder="查找设置…" autocomplete="off"></label><nav aria-label="设置分类" class="preferences-nav"></nav></aside>
      <form class="preferences-form"><div class="preferences-content">
        <section data-category="文件"><h2>文件</h2><p class="preferences-intro">选择打开文档和保存更改的方式。</p>
          <label class="preferences-row"><span><strong>启动时</strong><small>选择打开应用时显示的内容</small></span><select name="startup"><option value="restore">恢复上次会话</option><option value="blank">新建空白文档</option></select></label>
          <label class="preferences-row"><span><strong>文档打开方式</strong><small>应用于接下来打开的文档</small></span><select name="documentMode"><option value="windows">独立窗口</option><option value="tabs">标签页</option></select></label>
          <label class="preferences-row"><span><strong>自动保存</strong><small>编辑后自动保存已有文件</small></span><input class="preferences-switch" type="checkbox" name="autosave" role="switch"></label>
          <label class="preferences-row"><span><strong>保存延迟</strong><small>停止输入后等待的秒数</small></span><span class="preferences-number"><input name="autosaveDelay" type="number" min="0.2" max="60" step="0.1" required> 秒</span></label>
        </section>
        <section data-category="编辑器"><h2>编辑器</h2><p class="preferences-intro">调整适合阅读与书写的尺度。</p>
          <label class="preferences-row"><span><strong>字号</strong><small>正文和源码的基础字号</small></span><span class="preferences-number"><input name="fontSize" type="number" min="12" max="32" step="1" required> px</span></label>
          <label class="preferences-row"><span><strong>行宽</strong><small>编辑区域的最大宽度</small></span><span class="preferences-number"><input name="editorWidth" type="number" min="480" max="1600" step="10" required> px</span></label>
        </section>
        <section data-category="图像"><h2>图像</h2><p class="preferences-intro">管理插入图片的保存位置。</p>
          <label class="preferences-row"><span><strong>图片保存方式</strong><small>可保存在本地或使用 PicGo 上传</small></span><select name="imageMode"><option value="local">本地</option><option value="picgo">PicGo</option></select></label>
          <label class="preferences-path"><strong>PicGo / PicList 程序</strong><span><input name="picgoPath" type="text" placeholder="选择 PicGo 或 PicList 的可执行文件"><button type="button" data-path="picgoPath">选择…</button></span></label>
          <div class="preferences-row"><span><strong>PicGo 连接</strong><small>检查本机 PicGo 服务是否可用</small></span><button type="button" data-action="picgo">测试连接</button></div>
        </section>
        <section data-category="Markdown"><h2>Markdown</h2><p class="preferences-intro">设置打开文档时的编辑方式。</p>
          <label class="preferences-row"><span><strong>默认编辑模式</strong><small>打开文档时使用的编辑视图</small></span><select name="defaultMode"><option value="rich">所见即所得</option><option value="source">源码模式</option></select></label>
          <label class="preferences-row"><span><strong>源码行号</strong><small>在源码编辑器左侧显示行号</small></span><input class="preferences-switch" type="checkbox" name="sourceLineNumbers" role="switch"></label>
          <label class="preferences-row"><span><strong>源码复制空行处理</strong><small>只整理复制到剪贴板的文本</small></span><select name="sourceCopyMode"><option value="original">保持原样</option><option value="safe">去空行，保护 Markdown 语法</option><option value="compact">紧凑复制（去除块间空行）</option></select></label>
          <label class="preferences-row"><span><strong>自动配对中文括号和引号</strong></span><input class="preferences-switch" type="checkbox" name="chinesePairs" role="switch"></label>
          <label class="preferences-row"><span><strong>引号样式</strong></span><select name="quoteStyle"><option value="original">原样</option><option value="curly">弯引号</option><option value="corner">直角引号</option></select></label>
          <label class="preferences-row"><span><strong>写入中英文空格</strong><small>在新输入的汉字与拉丁字母或数字之间写入空格</small></span><input class="preferences-switch" type="checkbox" name="writeCjkSpaces" role="switch"></label>
          <label class="preferences-row"><span><strong>中文 Markdown 快捷输入</strong><small>行首输入 》 后按空格，创建引用</small></span><input class="preferences-switch" type="checkbox" name="chineseMarkdown" role="switch"></label>
          <label class="preferences-row"><span><strong>转换全角标点</strong><small>将新输入的常用全角逗号、句号等转换为半角</small></span><input class="preferences-switch" type="checkbox" name="convertPunctuation" role="switch"></label>
          <label class="preferences-row"><span><strong>保留单换行</strong><small>在所见即所得模式中显示 Markdown 正文的单换行</small></span><input class="preferences-switch" type="checkbox" name="preserveSoftBreaks" role="switch"></label>
        </section>
        <section data-category="导出"><h2>导出</h2><p class="preferences-intro">设置学术 PDF 排版与导出工具。工具路径留空时从系统路径查找。</p>
          <fieldset class="preferences-margins">
            <legend>学术 PDF 页边距</legend>
            <small>用于内置学术主题的「PDF（主题直出）」。单位为厘米。</small>
            <div>
              <label>上 <input name="academicMarginTop" type="number" min="0" step="0.01" required></label>
              <label>下 <input name="academicMarginBottom" type="number" min="0" step="0.01" required></label>
              <label>左 <input name="academicMarginLeft" type="number" min="0" step="0.01" required></label>
              <label>右 <input name="academicMarginRight" type="number" min="0" step="0.01" required></label>
            </div>
          </fieldset>
          <label class="preferences-path"><strong>Pandoc</strong><span><input name="pandocPath" type="text" placeholder="系统路径中的 pandoc"><button type="button" data-path="pandocPath">选择…</button></span><small data-export-path="pandoc"></small></label>
          <label class="preferences-path"><strong>Typst</strong><span><input name="typstPath" type="text" placeholder="系统路径中的 typst"><button type="button" data-path="typstPath">选择…</button></span><small data-export-path="typst"></small></label>
          <label class="preferences-path"><strong>XeLaTeX</strong><span><input name="xelatexPath" type="text" placeholder="系统路径中的 xelatex"><button type="button" data-path="xelatexPath">选择…</button></span><small data-export-path="xelatex"></small></label>
          <div class="preferences-row"><span><strong>导出环境</strong><small>检查当前填写的工具路径</small></span><button type="button" data-action="environment">检查环境</button></div>
        </section>
        <section data-category="外观"><h2>外观</h2><p class="preferences-intro">让工作区适应你的环境。</p>
          <label class="preferences-row"><span><strong>界面外观</strong><small>跟随系统或固定亮色、暗色</small></span><select name="appearance"><option value="system">跟随系统</option><option value="light">亮色</option><option value="dark">暗色</option></select></label>
          <label class="preferences-row"><span><strong>界面字体</strong><small>用于菜单、侧栏和设置。可选择或输入本机字体名，留空恢复默认。</small></span>
            <input name="fontFamily" type="text" list="preferences-fonts" maxlength="100" placeholder="默认字体" autocomplete="off">
            <datalist id="preferences-fonts"><option value="LXGW Neo ZhiSong"></option><option value="LXGW Neo XiHei"></option><option value="霞鹜文楷"></option><option value="PingFang SC"></option><option value="SimSun"></option><option value="Microsoft YaHei"></option><option value="Times New Roman"></option></datalist>
          </label>
          <div class="preferences-row" data-background-controls="light">
            <span><strong>浅色壁纸</strong><small>使用浅色主题时覆盖整个应用窗口</small></span>
            <span class="preferences-row-actions">
              <button type="button" data-action="choose-background" aria-label="选择浅色壁纸">选择图片…</button>
              <button type="button" data-action="clear-background" aria-label="恢复默认浅色背景">恢复默认</button>
            </span>
          </div>
          <div class="preferences-row" data-background-controls="dark">
            <span><strong>深色壁纸</strong><small>使用深色主题时覆盖整个应用窗口</small></span>
            <span class="preferences-row-actions">
              <button type="button" data-action="choose-background" aria-label="选择深色壁纸">选择图片…</button>
              <button type="button" data-action="clear-background" aria-label="恢复默认深色背景">恢复默认</button>
            </span>
          </div>
          <label class="preferences-row"><span><strong>壁纸可见度</strong><small>提高数值会让壁纸更明显</small></span><span class="preferences-range"><input name="wallpaperOpacity" type="range" min="0" max="100" step="1"><output></output></span></label>
          <label class="preferences-row"><span><strong>壁纸缩放</strong></span><span class="preferences-range"><input name="wallpaperScale" type="range" min="50" max="200" step="1"><output></output></span></label>
          <label class="preferences-row"><span><strong>壁纸适应方式</strong></span><select name="wallpaperFit"><option value="cover">铺满窗口</option><option value="contain">完整显示</option></select></label>
          <div class="preferences-row"><span><strong>主题文件夹</strong><small>管理你的自定义主题</small></span><button type="button" data-action="themes">打开文件夹</button></div>
        </section>
        <p class="preferences-empty" hidden>没有找到相关设置。</p><p class="preferences-result" role="status" aria-live="polite" hidden></p>
      </div></form>
    </div>`;
  const form = element.querySelector("form")!;
  const search = element.querySelector<HTMLInputElement>('input[type="search"]')!;
  const nav = element.querySelector<HTMLElement>(".preferences-nav")!;
  const sections = [...element.querySelectorAll<HTMLElement>("[data-category]")];
  const result = element.querySelector<HTMLElement>(".preferences-result")!;
  const empty = element.querySelector<HTMLElement>(".preferences-empty")!;
  const closeButton = element.querySelector<HTMLButtonElement>(".preferences-close")!;
  let draft: DeskPreferences;
  let previousFocus: HTMLElement | null = null;
  let activeCategory = "文件";
  let pathsRequested = false;
  let openRevision = 0;
  const pendingPaths = new Map<PathField, ReturnType<typeof setTimeout>>();
  const input = (name: keyof DeskPreferences) => form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement;
  const readDraft = (): DeskPreferences => {
    flushPaths();
    return {
      ...draft,
      pandocPath: input("pandocPath").value.trim(),
      typstPath: input("typstPath").value.trim(),
      xelatexPath: input("xelatexPath").value.trim(),
      picgoPath: input("picgoPath").value.trim(),
    };
  };
  function syncWallpaperZoom(values: DeskPreferences) {
    const control = input("wallpaperScale") as HTMLInputElement;
    control.min = values.wallpaperFit === "cover" ? "100" : "50";
    control.value = String(Math.max(Number(control.min), values.wallpaperScale));
    control.parentElement!.querySelector("output")!.textContent = control.value + "%";
  }

  function applyField(name: keyof DeskPreferences, commit = false) {
    const control = input(name);
    control.setCustomValidity("");
    if (!control.checkValidity()) {
      if (commit && control instanceof HTMLInputElement && control.type === "number") {
        result.textContent = "输入超出允许范围，已恢复上次保存的值。";
        result.hidden = false;
        control.value = isMarginField(name) ? marginToCm(draft[name]) : String(draft[name]);
      }
      return;
    }
    const previous = draft[name];
    let value: string | number | boolean = control.value;
    if (control instanceof HTMLInputElement && control.type === "checkbox") value = control.checked;
    else if (name === "autosaveDelay" || name === "fontSize" || name === "editorWidth" || name === "wallpaperOpacity" || name === "wallpaperScale") value = Number(control.value);
    else if (name === "fontFamily" || name === "pandocPath" || name === "typstPath" || name === "xelatexPath" || name === "picgoPath") value = control.value.trim();
    if (isMarginField(name)) value = cmToMargin(control.value, wordMargins[academicMarginFields[name]]);
    if (Object.is(previous, value)) return;
    const next = { ...draft, [name]: value };
    if ((isMarginField(name) && !validPdfMargins(academicPdfMargins(next))) || options.onSave(next, name) === false) {
      if (isMarginField(name)) {
        result.textContent = "页边距过宽，请为 A4 正文留出空间。已恢复上次保存的值。";
        result.hidden = false;
        control.value = marginToCm(draft[name]);
      }
      return;
    }
    draft = next;
    if (name === "wallpaperFit" || name === "wallpaperScale") syncWallpaperZoom(next);
    if (name === "wallpaperOpacity") control.parentElement!.querySelector("output")!.textContent = next[name] + "%";
  }
  function flushPath(name: PathField) {
    const timer = pendingPaths.get(name);
    if (timer !== undefined) clearTimeout(timer);
    pendingPaths.delete(name);
    applyField(name);
  }
  function flushPaths() {
    for (const name of [...pendingPaths.keys()]) flushPath(name);
  }
  function showCategory() {
    const term = search.value.trim().toLocaleLowerCase();
    let count = 0;
    for (const section of sections) {
      const visible = term ? section.textContent!.toLocaleLowerCase().includes(term) : section.dataset.category === activeCategory;
      section.hidden = !visible;
      if (visible) count++;
    }
    empty.hidden = count > 0;
    if (!pathsRequested && options.onLoadExportPaths && sections.some((section) => section.dataset.category === "导出" && !section.hidden)) {
      pathsRequested = true;
      const revision = openRevision;
      const display = (paths?: ExportToolPaths) => {
        if (revision !== openRevision) return;
        for (const tool of ["pandoc", "typst", "xelatex"] as const) {
          const path = paths?.[tool];
          element.querySelector('[data-export-path="' + tool + '"]')!.textContent =
            path ? "从系统路径找到 " + path : "系统路径中未找到该工具";
        }
      };
      void options.onLoadExportPaths().then(display, () => display());
    }
    for (const button of nav.querySelectorAll<HTMLButtonElement>("button")) {
      const selected = !term && button.dataset.category === activeCategory;
      button.classList.toggle("is-active", selected);
      if (selected) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
    }
  }
  for (const section of sections) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = section.dataset.category!;
    button.dataset.category = section.dataset.category;
    button.addEventListener("click", () => { activeCategory = button.dataset.category!; search.value = ""; result.hidden = true; showCategory(); });
    nav.append(button);
  }
  function close() {
    if (element.hidden) return;
    flushPaths();
    applyField("fontFamily");
    element.hidden = true;
    document.removeEventListener("keydown", onKeyDown, true);
    options.onClose();
    if (previousFocus?.isConnected) previousFocus.focus();
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && !document.querySelector("dialog[open]") && event.target instanceof Node && element.contains(event.target)) { event.preventDefault(); event.stopPropagation(); close(); }
  }
  closeButton.addEventListener("click", close);
  search.addEventListener("input", showCategory);
  const fontControl = input("fontFamily") as HTMLInputElement;
  fontControl.addEventListener("click", (event) => {
    if (!event.isTrusted || !fontControl.showPicker || matchMedia("(forced-colors: active)").matches) return;
    if (event.clientX < fontControl.getBoundingClientRect().right - 34) return;
    fontControl.showPicker();
  });
  form.addEventListener("submit", (event) => { event.preventDefault(); applyField("fontFamily"); });
  const pathFields: readonly PathField[] = ["pandocPath", "typstPath", "xelatexPath", "picgoPath"];
  form.addEventListener("input", (event) => {
    const control = event.target;
    if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement)) return;
    const name = control.name as keyof DeskPreferences;
    if (!name) return;
    if (pathFields.includes(name as PathField)) {
      const path = name as PathField;
      const timer = pendingPaths.get(path);
      if (timer !== undefined) clearTimeout(timer);
      pendingPaths.set(path, setTimeout(() => flushPath(path), 250));
    } else if (isMarginField(name)) {
      control.setCustomValidity("");
    } else applyField(name);
  });
  form.addEventListener("change", (event) => {
    const control = event.target;
    if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement) || !control.name) return;
    const name = control.name as keyof DeskPreferences;
    if (pathFields.includes(name as PathField)) flushPath(name as PathField);
    else applyField(name, true);
  });
  async function run(button: HTMLButtonElement, action: () => Promise<string | null>, other?: HTMLButtonElement) {
    button.disabled = true;
    if (other) other.disabled = true;
    result.hidden = false;
    result.textContent = "处理中…";
    try {
      const message = await action();
      result.textContent = message;
      result.hidden = message === null;
    } catch (error) { result.textContent = `操作失败：${String(error)}`; }
    finally {
      button.disabled = false;
      if (other) other.disabled = false;
    }
  }
  element.querySelector<HTMLButtonElement>('[data-action="environment"]')!.addEventListener("click", (event) => void run(event.currentTarget as HTMLButtonElement, () => options.onCheckEnvironment(readDraft())));
  element.querySelector<HTMLButtonElement>('[data-action="picgo"]')!.addEventListener("click", (event) => void run(event.currentTarget as HTMLButtonElement, () => options.onTestPicGo(readDraft())));
  element.querySelector<HTMLButtonElement>('[data-action="themes"]')!.addEventListener("click", (event) => void run(event.currentTarget as HTMLButtonElement, async () => { await options.onOpenThemeDirectory(); return "已打开主题文件夹"; }));
  const { onChooseBackground, onClearBackground } = options;
  for (const scheme of ["light", "dark"] as const) {
    const row = element.querySelector<HTMLElement>('[data-background-controls="' + scheme + '"]')!;
    if (!onChooseBackground || !onClearBackground) {
      row.hidden = true;
      continue;
    }
    const choose = row.querySelector<HTMLButtonElement>('[data-action="choose-background"]')!;
    const clear = row.querySelector<HTMLButtonElement>('[data-action="clear-background"]')!;
    choose.addEventListener("click", () => void run(choose, () => onChooseBackground(scheme), clear));
    clear.addEventListener("click", () => void run(clear, () => onClearBackground(scheme), choose));
  }
  for (const button of element.querySelectorAll<HTMLButtonElement>('[data-path]')) {
    button.hidden = !options.onChoosePath;
    button.addEventListener("click", async () => {
      const field = button.dataset.path as PathField;
      try { const selected = await options.onChoosePath?.(field, input(field).value); if (selected && !element.hidden) { input(field).value = selected; flushPath(field); } }
      catch (error) { result.hidden = false; result.textContent = `无法选择文件：${String(error)}`; }
    });
  }
  return {
    element,
    syncAppearance(value: DeskPreferences["appearance"]) {
      if (element.hidden) return;
      input("appearance").value = value;
      draft.appearance = value;
    },
    open(preferences: DeskPreferences, category: PreferencesCategory = "文件") {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      draft = { ...preferences };
      for (const name of ["pandocPath", "typstPath", "xelatexPath", "startup", "documentMode", "autosaveDelay", "fontSize", "fontFamily", "editorWidth", "quoteStyle", "imageMode", "defaultMode", "sourceCopyMode", "appearance", "picgoPath", "wallpaperOpacity", "wallpaperScale", "wallpaperFit"] as const) input(name).value = String(draft[name]);
      for (const name of ["autosave", "sourceLineNumbers", "preserveSoftBreaks", "chinesePairs", "writeCjkSpaces", "chineseMarkdown", "convertPunctuation"] as const) {
        (input(name) as HTMLInputElement).checked = draft[name];
      }
      for (const field of marginFields) {
        const control = input(field);
        control.value = marginToCm(draft[field]);
        control.setCustomValidity("");
      }
      openRevision++;
      pathsRequested = false;
      syncWallpaperZoom(draft);
      input("wallpaperOpacity").parentElement!.querySelector("output")!.textContent = draft.wallpaperOpacity + "%";
      search.value = ""; activeCategory = category; result.hidden = true;
      showCategory(); element.hidden = false;
      document.addEventListener("keydown", onKeyDown, true);
      search.focus();
    },
    close,
    isOpen: () => !element.hidden,
  };
}
