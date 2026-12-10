import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import type { RecoveryEntry } from "./autosave";
import type { ColorScheme } from "./ui/theme";
import type { PdfMargins } from "./export/pdf-margins";

export const documentWindowLabel = () => isTauri() ? getCurrentWindow().label : "main";
export const supportsDocumentWindows = () => isTauri();

export const openDocumentWindow = (path?: string, recovery?: RecoveryEntry) =>
  invoke<{ label: string; created: boolean }>("open_document_window", { path, recovery });
export const claimDocumentWindow = (path: string) => isTauri()
  ? invoke<{ label: string; claimed: boolean; existingPath: string | null }>("claim_document_window", { path })
  : Promise.resolve({ label: "main", claimed: true, existingPath: path });
export const releaseDocumentPath = (path: string) => isTauri()
  ? invoke<void>("release_document_path", { path })
  : Promise.resolve();

export const listOrphanRecoveries = () => invoke<{ label: string; entries: RecoveryEntry[] }[]>("list_orphan_recoveries");
export const clearOrphanRecovery = (label: string) => invoke<void>("clear_orphan_recovery", { label });
export const takeOpenRequests = () => invoke<string[]>("take_open_requests");
export const previousDocumentWindows = () => invoke<string[]>("take_previous_document_windows");
export const acknowledgeDocumentWindow = (path: string) => invoke<void>("ack_previous_document_window", { path });

export function usesInWindowMenu(): boolean {
  return !isTauri() || /\bWindows\b/i.test(navigator.userAgent);
}

export function showCurrentWindow(hasWallpaper: boolean): Promise<void> {
  return isTauri() ? invoke<void>("show_ready_window", { hasWallpaper }) : Promise.resolve();
}

export function closeCurrentWindow(): Promise<void> {
  return isTauri() ? getCurrentWindow().close() : Promise.resolve();
}

export function setWindowTitle(title: string): Promise<void> {
  return isTauri() ? getCurrentWindow().setTitle(title) : Promise.resolve();
}

export function setWindowTheme(theme: ColorScheme | null): Promise<void> {
  return isTauri() ? getCurrentWindow().setTheme(theme) : Promise.resolve();
}

export const pickBackgroundImage = () => open({
  title: "选择窗口背景图片",
  multiple: false,
  directory: false,
  filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] }],
});
export const loadBackgroundImage = (scheme: ColorScheme) => invoke<{ url: string; downsample: boolean } | null>("load_background_image", { scheme });
export const setBackgroundImage = (scheme: ColorScheme, path: string) => invoke<void>("set_background_image", { scheme, path });
export const clearBackgroundImage = (scheme: ColorScheme) => invoke<void>("clear_background_image", { scheme });

export const interfaceFont = (family: string) => invoke<string | null>("interface_font", { family });
export const listThemes = () => invoke<string[]>("list_themes");
export const readTheme = (name: string) => invoke<string>("read_theme", { name });
export const openThemes = () => invoke<void>("open_themes_dir");
export const openProfiles = () => invoke<void>("open_pandoc_profiles");
export const probePicGo = (path: string) => invoke<void>("probe_picgo", { picgoPath: path || null });
export interface ExportToolPaths {
  pandoc: string | null;
  typst: string | null;
  xelatex: string | null;
}
export const exportToolPaths = () => invoke<ExportToolPaths>("export_tool_paths");
export const pandocEnvironment = (pandocPath: string, typstPath: string, xelatexPath: string) =>
  invoke<{ pandoc: string; typst: string; xelatex: string }>("pandoc_environment", { pandocPath: pandocPath || null, typstPath: typstPath || null, xelatexPath: xelatexPath || null });
export const exportPandoc = (content: string, docPath: string | null, profile: string, defaultName: string, pandocPath: string, typstPath: string, xelatexPath: string) =>
  invoke<string | null>("export_pandoc", { content, docPath, profile, defaultName, pandocPath: pandocPath || null, typstPath: typstPath || null, xelatexPath: xelatexPath || null });
export const openOutput = (path: string, reveal: boolean) => invoke<void>("open_export", { path, reveal });
export const resolveImage = (docPath: string, src: string) => invoke<string>("resolve_image_src", { docPath, src });
export const saveDroppedImage = (docPath: string, path: string) => invoke<string>("save_dropped_image", { docPath, path });
export const uploadImage = (docPath: string, relativePath: string, picgoPath: string) =>
  invoke<string>("upload_picgo", { docPath, relativePath, picgoPath: picgoPath || null });
export const pickExportTool = (name: "Pandoc" | "Typst" | "XeLaTeX" | "PicGo / PicList") =>
  open({ multiple: false, directory: false, title: `选择 ${name} 可执行文件` });

export const supportsThemePdf = () => isTauri() && /\bWindows\b/i.test(navigator.userAgent);
export const exportThemePdf = (html: string, suggested: string, docPath: string | null, margins: PdfMargins | null) =>
  invoke<string | null>("export_theme_pdf", { html, suggested, docPath, margins });