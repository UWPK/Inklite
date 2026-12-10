import type { SourceCopyMode } from "../editor/source-copy";
import type { Theme } from "./theme";
import { a4, validPdfMargins, wordMargins, type PdfMargins } from "../export/pdf-margins";

export const academicMarginFields = {
  academicMarginTop: "top", academicMarginBottom: "bottom",
  academicMarginLeft: "left", academicMarginRight: "right",
} as const;
export type AcademicMarginField = keyof typeof academicMarginFields;

export interface DeskPreferences extends Record<AcademicMarginField, number> {
  pandocPath: string;
  typstPath: string;
  xelatexPath: string;
  imageMode: "local" | "picgo";
  picgoPath: string;
  customTheme: string;
  lightTheme: string;
  darkTheme: string;
  wallpaperOpacity: number;
  wallpaperScale: number;
  wallpaperFit: "cover" | "contain";
  startup: "restore" | "blank";
  documentMode: "windows" | "tabs";
  autosave: boolean;
  autosaveDelay: number;
  fontSize: number;
  fontFamily: string;
  editorWidth: number;
  defaultMode: "rich" | "source";
  sourceLineNumbers: boolean;
  sourceCopyMode: SourceCopyMode;
  preserveSoftBreaks: boolean;
  chinesePairs: boolean;
  quoteStyle: "original" | "curly" | "corner";
  writeCjkSpaces: boolean;
  chineseMarkdown: boolean;
  convertPunctuation: boolean;
  appearance: Theme;
}

export const preferencesKey = "markdown-desk-preferences";
const defaults: DeskPreferences = {
  pandocPath: "", typstPath: "", xelatexPath: "", imageMode: "local", picgoPath: "", customTheme: "", lightTheme: "", darkTheme: "", wallpaperOpacity: 28, wallpaperScale: 100, wallpaperFit: "cover",
  startup: "restore", documentMode: "windows", autosave: true, autosaveDelay: 1.5, fontSize: 16, fontFamily: "", editorWidth: 860,
  defaultMode: "rich", sourceLineNumbers: false, sourceCopyMode: "original",
  preserveSoftBreaks: false, appearance: "system",
  chinesePairs: false, quoteStyle: "original", writeCjkSpaces: false, chineseMarkdown: false, convertPunctuation: false,
  academicMarginTop: wordMargins.top, academicMarginBottom: wordMargins.bottom,
  academicMarginLeft: wordMargins.left, academicMarginRight: wordMargins.right,
};

export function readPreferences(): DeskPreferences {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(preferencesKey) ?? "{}");
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return { ...defaults };
    const v = stored as Partial<DeskPreferences>;
    const number = (value: unknown, fallback: number, min: number, max: number) =>
      typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : fallback;
    const margins = {
      top: number(v.academicMarginTop, wordMargins.top, 0, a4.height),
      bottom: number(v.academicMarginBottom, wordMargins.bottom, 0, a4.height),
      left: number(v.academicMarginLeft, wordMargins.left, 0, a4.width),
      right: number(v.academicMarginRight, wordMargins.right, 0, a4.width),
    };
    const safeMargins = validPdfMargins(margins) ? margins : wordMargins;
    return {
      academicMarginTop: safeMargins.top, academicMarginBottom: safeMargins.bottom,
      academicMarginLeft: safeMargins.left, academicMarginRight: safeMargins.right,
      pandocPath: typeof v.pandocPath === "string" ? v.pandocPath : "",
      typstPath: typeof v.typstPath === "string" ? v.typstPath : "",
      xelatexPath: typeof v.xelatexPath === "string" ? v.xelatexPath : "",
      imageMode: v.imageMode === "picgo" ? "picgo" : "local",
      picgoPath: typeof v.picgoPath === "string" ? v.picgoPath : "",
      customTheme: typeof v.customTheme === "string" ? v.customTheme : "",
      lightTheme: typeof v.lightTheme === "string" ? v.lightTheme : "",
      darkTheme: typeof v.darkTheme === "string" ? v.darkTheme : "",
      wallpaperOpacity: number(v.wallpaperOpacity, defaults.wallpaperOpacity, 0, 100),
      wallpaperScale: number(v.wallpaperScale, defaults.wallpaperScale, 50, 200),
      wallpaperFit: v.wallpaperFit === "contain" ? "contain" : "cover",
      startup: v.startup === "blank" ? "blank" : "restore",
      documentMode: v.documentMode === "tabs" ? "tabs" : "windows",
      autosave: typeof v.autosave === "boolean" ? v.autosave : defaults.autosave,
      autosaveDelay: number(v.autosaveDelay, defaults.autosaveDelay, 0.2, 60),
      fontSize: number(v.fontSize, defaults.fontSize, 12, 32),
      fontFamily: typeof v.fontFamily === "string" ? v.fontFamily.trim().slice(0, 100) : "",
      editorWidth: number(v.editorWidth, defaults.editorWidth, 480, 1600),
      defaultMode: v.defaultMode === "source" ? "source" : "rich",
      sourceLineNumbers: v.sourceLineNumbers === true,
      sourceCopyMode: v.sourceCopyMode === "safe" || v.sourceCopyMode === "compact" ? v.sourceCopyMode : "original",
      preserveSoftBreaks: v.preserveSoftBreaks === true,
      chinesePairs: v.chinesePairs === true,
      quoteStyle: v.quoteStyle === "corner" || v.quoteStyle === "curly" ? v.quoteStyle : "original",
      writeCjkSpaces: v.writeCjkSpaces === true,
      chineseMarkdown: v.chineseMarkdown === true,
      convertPunctuation: v.convertPunctuation === true,
      appearance: v.appearance === "light" || v.appearance === "dark" ? v.appearance : "system",
    };
  } catch {
    return { ...defaults };
  }
}

export function academicPdfMargins(preferences: DeskPreferences): PdfMargins {
  return {
    top: preferences.academicMarginTop, bottom: preferences.academicMarginBottom,
    left: preferences.academicMarginLeft, right: preferences.academicMarginRight,
  };
}

export function storePreferences(preferences: DeskPreferences): void {
  localStorage.setItem(preferencesKey, JSON.stringify(preferences));
}
