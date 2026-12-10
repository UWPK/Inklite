use std::{collections::HashMap, sync::Mutex};
use tauri::{AppHandle, Manager, menu::MenuItemKind};
#[cfg(not(windows))]
use tauri::{
    Emitter, Runtime,
    menu::{CheckMenuItemBuilder, Menu, MenuBuilder, MenuEvent, MenuItemBuilder, SubmenuBuilder},
};

#[derive(Default)]
pub struct MenuChecks(Mutex<HashMap<String, bool>>);
fn apply_menu_checks<R: tauri::Runtime>(
    items: Vec<MenuItemKind<R>>,
    checks: &HashMap<String, bool>,
) -> tauri::Result<()> {
    for item in items {
        match item {
            MenuItemKind::Submenu(submenu) => apply_menu_checks(submenu.items()?, checks)?,
            MenuItemKind::Check(check) => {
                if let Some(value) = checks.get(check.id().as_ref()) {
                    check.set_checked(*value)?;
                }
            }
            _ => {}
        }
    }
    Ok(())
}

#[tauri::command]
pub fn set_menu_checks(app: AppHandle, checks: HashMap<String, bool>) -> Result<(), String> {
    if let Some(state) = app.try_state::<MenuChecks>() {
        if let Ok(mut map) = state.0.lock() {
            map.extend(checks.clone());
        }
    }
    if let Some(menu) = app.menu() {
        apply_menu_checks(menu.items().map_err(|e| e.to_string())?, &checks)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
#[cfg(not(windows))]
pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    build_with_recent(app, &[])
}
#[tauri::command]
pub fn set_recent_files(app: AppHandle, paths: Vec<String>) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let menu = build_with_recent(&app, &paths).map_err(|e| e.to_string())?;
        app.set_menu(menu).map_err(|e| e.to_string())?;
    }
    #[cfg(windows)]
    let _ = (app, paths);
    Ok(())
}
#[cfg(not(windows))]
fn build_with_recent<R: Runtime>(app: &AppHandle<R>, recent: &[String]) -> tauri::Result<Menu<R>> {
    let mut recent_menu = SubmenuBuilder::new(app, "最近打开");
    if recent.is_empty() {
        recent_menu = recent_menu.item(
            &MenuItemBuilder::with_id("menu_recent_none", "暂无最近文件")
                .enabled(false)
                .build(app)?,
        );
    } else {
        for (i, path) in recent.iter().enumerate() {
            recent_menu = recent_menu.text(
                format!("menu_recent_{i}"),
                path.rsplit(['/', '\\']).next().unwrap_or(path),
            );
        }
        recent_menu = recent_menu
            .separator()
            .text("menu_recent_clear", "清除最近记录");
    }
    let recent_menu = recent_menu.build()?;
    let export = SubmenuBuilder::new(app, "导出")
        .text("menu_pandoc_pdf-typst", "PDF (Typst)…")
        .text("menu_pandoc_pdf-xelatex", "PDF (XeLaTeX)…")
        .text("menu_pandoc_latex-source", "LaTeX 源码…")
        .text("menu_pandoc_docx-standard", "Word…")
        .separator()
        .text("menu_export_html", "HTML…")
        .text("menu_export_rtf", "RTF…")
        .text("menu_open_pandoc_profiles", "打开导出配置目录")
        .build()?;
    let file = SubmenuBuilder::new(app, "文件(&F)")
        .item(
            &MenuItemBuilder::with_id("menu_new", "新建")
                .accelerator("CmdOrCtrl+N")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("menu_open", "打开文件…")
                .accelerator("CmdOrCtrl+O")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("menu_open_folder", "打开文件夹…")
                .accelerator("CmdOrCtrl+Shift+O")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("menu_quick_open", "快速打开…")
                .accelerator("CmdOrCtrl+P")
                .build(app)?,
        )
        .item(&recent_menu)
        .separator()
        .item(
            &MenuItemBuilder::with_id("menu_save", "保存")
                .accelerator("CmdOrCtrl+S")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("menu_save_as", "另存为…")
                .accelerator("CmdOrCtrl+Shift+S")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("menu_save_all", "全部保存")
                .accelerator("CmdOrCtrl+Alt+S")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("menu_close_document", "关闭当前文档")
                .accelerator("CmdOrCtrl+W")
                .build(app)?,
        )
        .item(&export)
        .separator()
        .item(
            &MenuItemBuilder::with_id("menu_preferences", "偏好设置…")
                .accelerator("CmdOrCtrl+Comma")
                .build(app)?,
        )
        .quit()
        .build()?;
    let edit = SubmenuBuilder::new(app, "编辑(&E)")
        .text("menu_undo", "撤销")
        .text("menu_redo", "重做")
        .separator()
        .item(
            &MenuItemBuilder::with_id("menu_cut", "剪切")
                .accelerator("CmdOrCtrl+X")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("menu_copy", "复制")
                .accelerator("CmdOrCtrl+C")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("menu_copy_markdown", "复制为紧凑 Markdown")
                .accelerator("CmdOrCtrl+Shift+C")
                .build(app)?,
        )
        .paste()
        .item(
            &MenuItemBuilder::with_id("menu_select_all", "全选")
                .accelerator("CmdOrCtrl+A")
                .build(app)?,
        )
        .separator()
        .item(
            &MenuItemBuilder::with_id("menu_find", "查找与替换…")
                .accelerator("CmdOrCtrl+F")
                .build(app)?,
        )
        .text("menu_image_settings", "图片上传设置…")
        .build()?;
    let mut headings = SubmenuBuilder::new(app, "标题");
    for level in 1..=6 {
        headings = headings.text(format!("menu_heading_{level}"), format!("标题 {level}"));
    }
    let layout = SubmenuBuilder::new(app, "排版(&P)")
        .text("menu_paragraph", "正文")
        .item(&headings.build()?)
        .separator()
        .text("menu_blockquote", "引用")
        .text("menu_bullet_list", "无序列表")
        .text("menu_ordered_list", "有序列表")
        .text("menu_task_list", "任务列表")
        .separator()
        .text("menu_table", "插入表格…")
        .text("menu_code_block", "代码块")
        .text("menu_math_block", "公式块")
        .text("menu_horizontal_rule", "分隔线")
        .separator()
        .text("menu_document_metadata", "文档元数据…")
        .separator()
        .text("menu_mark_bold", "加粗")
        .text("menu_mark_italic", "斜体")
        .text("menu_mark_strike", "删除线")
        .text("menu_mark_code", "行内代码")
        .text("menu_math_inline", "行内公式")
        .text("menu_link", "链接…")
        .separator()
        .text("menu_clear_format", "清除格式")
        .build()?;
    let checked = |id: &str| {
        app.try_state::<MenuChecks>()
            .and_then(|s| s.0.lock().ok().and_then(|m| m.get(id).copied()))
            .unwrap_or(false)
    };
    let view = SubmenuBuilder::new(app, "视图(&V)")
        .item(
            &CheckMenuItemBuilder::with_id("menu_toggle_sidebar", "文件侧栏")
                .checked(checked("menu_toggle_sidebar"))
                .accelerator("CmdOrCtrl+Backslash")
                .build(app)?,
        )
        .item(
            &CheckMenuItemBuilder::with_id("menu_toggle_outline", "大纲")
                .checked(checked("menu_toggle_outline"))
                .accelerator("CmdOrCtrl+Shift+Backslash")
                .build(app)?,
        )
        .item(
            &CheckMenuItemBuilder::with_id("menu_toggle_history", "历史版本")
                .checked(checked("menu_toggle_history"))
                .build(app)?,
        )
        .item(
            &CheckMenuItemBuilder::with_id("menu_source", "源代码模式")
                .checked(checked("menu_source"))
                .accelerator("CmdOrCtrl+Slash")
                .build(app)?,
        )
        .item(
            &CheckMenuItemBuilder::with_id("menu_focus", "专注模式")
                .checked(checked("menu_focus"))
                .accelerator("F8")
                .build(app)?,
        )
        .item(
            &CheckMenuItemBuilder::with_id("menu_typewriter", "打字机模式")
                .checked(checked("menu_typewriter"))
                .accelerator("F9")
                .build(app)?,
        )
        .item(
            &CheckMenuItemBuilder::with_id("menu_toggle_autosave", "自动保存")
                .checked(checked("menu_toggle_autosave"))
                .build(app)?,
        )
        .separator()
        .item(
            &MenuItemBuilder::with_id("menu_zoom_in", "放大")
                .accelerator("CmdOrCtrl+=")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("menu_zoom_out", "缩小")
                .accelerator("CmdOrCtrl+-")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("menu_zoom_reset", "重置缩放")
                .accelerator("CmdOrCtrl+0")
                .build(app)?,
        )
        .build()?;
    let mut themes = SubmenuBuilder::new(app, "主题(&T)");
    for (id, label) in [
        ("menu_theme_default", "Inklite"),
        ("menu_theme_academic", "Academic"),
        ("menu_theme_academic_numbered", "Academic (Numbered)"),
        ("menu_theme_academic_official", "Academic (Official)"),
    ] {
        themes = themes.item(
            &CheckMenuItemBuilder::with_id(id, label)
                .checked(checked(id))
                .build(app)?,
        );
    }
    if let Ok(names) = crate::commands::themes::theme_names(app) {
        let names = names.iter().filter(|name| {
            !matches!(
                name.to_ascii_lowercase().as_str(),
                "academic.css" | "academic-numbered.css" | "academic-official.css"
            )
        });
        let mut light = SubmenuBuilder::new(app, "Light Themes");
        let mut dark = SubmenuBuilder::new(app, "Dark Themes");
        let mut counts = [0, 0];
        for (i, name) in names.enumerate() {
            let id = format!("menu_theme_{i}");
            let display = std::path::Path::new(name)
                .file_stem()
                .and_then(|x| x.to_str())
                .unwrap_or(name);
            let item = CheckMenuItemBuilder::with_id(id.as_str(), display)
                .checked(checked(&id))
                .build(app)?;
            let dark_name = display
                .to_lowercase()
                .split([' ', '_', '-', '.'])
                .any(|part| matches!(part, "dark" | "black" | "night" | "深色" | "暗色" | "夜间"));
            if dark_name {
                dark = dark.item(&item);
            } else {
                light = light.item(&item);
            }
            counts[usize::from(dark_name)] += 1;
        }
        if counts != [0, 0] {
            themes = themes.separator();
        }
        if counts[0] > 0 {
            themes = themes.item(&light.build()?);
        }
        if counts[1] > 0 {
            themes = themes.item(&dark.build()?);
        }
    }
    let themes = themes
        .separator()
        .text("menu_open_themes", "打开主题目录")
        .text("menu_refresh_themes", "刷新主题列表")
        .build()?;
    let help = SubmenuBuilder::new(app, "帮助(&H)")
        .text("menu_shortcuts", "快捷键速查")
        .text("menu_pandoc_environment", "检查 Pandoc 环境")
        .separator()
        .text("menu_about", "关于 Inklite")
        .build()?;
    MenuBuilder::new(app)
        .items(&[&file, &edit, &layout, &view, &themes, &help])
        .build()
}
#[cfg(not(windows))]
pub fn on_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    let id = event.id().as_ref();
    if id.starts_with("menu_") {
        let window = app
            .webview_windows()
            .into_values()
            .find(|window| window.is_focused().unwrap_or(false))
            .or_else(|| app.get_webview_window("main"));
        if let Some(window) = window {
            let _ = app.emit_to(window.label(), "menu", id);
        }
    }
}
