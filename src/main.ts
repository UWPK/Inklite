// App controller (Phases 1–2). Coordinates the single Milkdown editor with the
// tab manager, the workspace sidebar, and the external-change watcher. All
// markdown conversion goes through serializer.ts; all disk access through
// ipc.ts (§3.2, §5).
import { flushMath, insertMath } from "./editor/math";
import { bracketMathForPandoc } from "./editor/latex-brackets";
import { closeTableDialog, showTableDialog } from "./editor/table";
import { selectionTools } from "./editor/selection-tools";
import { installEditorContextMenu } from "./editor/editor-context-menu";
import { activeState, editorCommands } from "./ui/toolbar";
import { createPreferencesPage, type PreferencesCategory } from "./ui/preferences-page";
import "./ui/preferences-page.css";
import { installQuickOpen, type QuickEntry } from "./ui/quick-open";
import { shortcutAction } from "./ui/shortcuts";
import "./styles.css";
import "./styles/desk.css";

import { AppMenu } from "./ui/app-menu";
import { installWindowTitlebar, showDeskDialog } from "./ui/window-titlebar";
import { openContextMenu } from "./ui/contextmenu";
import { cssFontFamily } from "./ui/font-family";
import { scopeThemeCss, themeCanvas } from "./ui/theme-css";
import { academicTheme, academicThemes, externalThemeScheme, externalThemes } from "./ui/academic-themes";
import { academicPreview } from "./editor/academic-preview";
import "./styles/academic-editor.css";
import "./styles/academic-numbering.css";
import "./styles/typora-adapter.css";
import { redo, undo } from "@milkdown/kit/prose/history";
import { Fragment } from "@milkdown/kit/prose/model";
import type { SourceMode } from "./editor/source-mode";
import { writingModes } from "./editor/writing-modes";
import { deskImages } from "./editor/desk-images";
import { DeskStats } from "./ui/desk-stats";
import { academicPdfMargins, preferencesKey, readPreferences, storePreferences, type DeskPreferences } from "./ui/desk-preferences";
import { validPdfMargins } from "./export/pdf-margins";


import * as desk from "./desk-ipc";
import { editorViewCtx, parserCtx, remarkCtx, type Editor } from "@milkdown/kit/core";
import { richStatistics } from "./editor/document-stats";
import { plainTailRefresh } from "./editor/plain-tail-refresh";
import { chineseTyping } from "./editor/chinese-typing";
import { type CaretSnapshot, caretOf, createEditor, resetHistory } from "./editor/milkdown";
import { docToMarkdown, markdownToDoc, selectionToMarkdown } from "./editor/serializer";
import { setSoftBreaks } from "./editor/soft-breaks";
import { docToHtml, htmlToDoc, serializeDocHtml } from "./editor/html-serializer";
import type { SplitFile } from "./editor/frontmatter";
import { joinFrontMatter, replaceFrontMatterInner, splitFrontMatter } from "./editor/frontmatter";

import { renderExportDiagrams } from "./editor/mermaid";
import { buildStandaloneHtml } from "./export/html";
import { sanitizeHtml } from "./sanitize";
import {
  type Settings,
  type FileNode,
  type UnlistenFn,
  type WorkspaceChange,

  clearRecovery,
  confirmDiscard,
  createFolder,
  createNote,
  exportHtml,
  exportRtf,
  installCloseGuard,
  listHistory,
  moveToTrash,
  loadRecovery,
  loadSettings,
  markdownToHtml,
  type MergeReport,
  mergeExternal,
  onMenuAction,
  onFilesDropped,
  onOpenFile,
  onDocumentRenamed,
  onWorkspaceChange,
  openFile,
  openExternal,
  openLocalReference,
  openFolder,
  pickFileToOpen,
  pickFolder,
  readSnapshot,

  renameEntry,
  restoreFromTrash,
  restoreSnapshot,
  saveClipboardImage,
  saveFile,
  pickSavePath,
  saveRecovery,
  saveSettings,
  setMenuChecks,
  setRecentFiles,
  showAbout,
  suggestNoteName,
  takeLaunchPath,
  type TrashEntry,
  watchFolder,
  unwatchDocumentFolder,
  writeConflictCopy,
} from "./ipc";
import { ActionDispatcher, type ActionSource } from "./actions";
import { AutosaveScheduler, type RecoveryEntry, selectDirtySaved, snapshotDirty } from "./autosave";
import { pasteEditorText } from "./editor/math-paste";
import { isExternallyOpenable, linkHrefFrom, localReference } from "./links";
import { isAtOrUnder, selectOpenable } from "./paths";
import {
  blocksWrite,
  decideAction,
  describeSaveAll,
  selectMine,
  selectRemovedOnDisk,
  selectSavable,
} from "./sync";
import { ZOOM_DEFAULT, formatZoom, normalizeZoom, zoomIn, zoomOut } from "./zoom";
import { RECENT_LIMIT, forgetRecent, normalizeRecent, pushRecent } from "./recent";
import { ConflictBar } from "./ui/conflictbar";


import { History } from "./ui/history";
import { Outline } from "./ui/outline";
import {
  PANE_LIMITS,
  type PaneState,
  type RailTab,
  defaultPaneState,
  effectiveLayout,


  restorePaneState,
  selectRailTab,

  setSidebarWidth,
  toSettingsPatch,

} from "./ui/panes";

import { attachResizer, initResizeHandle, syncHandleValue } from "./ui/resizer";
import { SearchBar } from "./ui/search";
import { Sidebar } from "./ui/sidebar";

import { type TabState, type DocFormat, TabManager } from "./ui/tabs";
import { ThemeController, isTheme, type ColorScheme } from "./ui/theme";


import { EMPTY, FIRST_RUN } from "./welcome";

let editor: Editor;
let tabs: TabManager;
let sidebar: Sidebar;
let statusBar: DeskStats | null = null;
let sourceMode: SourceMode | null = null;
let switchingSource = false;
let documentEpoch = 0;
let outlineTimer: number | undefined;
const tabRevisions = new WeakMap<TabState, number>();
const preferences = readPreferences();
const isPrimaryWindow = desk.documentWindowLabel() === "main";
const recentKey = "markdown-desk-recent-files";
let restoringSession = true;
let openQueue: Promise<unknown> = Promise.resolve();
let unappliedRecovery: RecoveryEntry[] = [];
let journalWrite = Promise.resolve();
let closingWindow = false;
const recoveredTabs = new WeakSet<TabState>();
let outline: Outline | null = null;
let history: History | null = null;
let searchBar: SearchBar | null = null;
let conflictBar: ConflictBar | null = null;
let autosave: AutosaveScheduler | null = null;
let autosaveEnabled = preferences.autosave;

let autosaveDebounceMs = preferences.autosaveDelay * 1000;
let theme: ThemeController | null = null;
/** Writing-surface zoom multiplier; chrome is deliberately unaffected (`zoom.ts`). */
let editorZoom = ZOOM_DEFAULT;
/** Recently opened files, newest first. Paths only, never contents (§3.2). */
let recentFiles: string[] = [];
/**
 * Whether this is the very first launch, which decides between the welcome
 * document and a blank one.
 *
 * Derived from the settings file having never been written (`version` is 0 for
 * `Settings::default()`, and `save_settings` always stamps the current version)
 * — not from "nothing was restored", which is also true whenever an existing
 * user closes their last tab. Defaults to `false` so a settings load that
 * *fails* shows a returning user a blank page rather than the tour: the tour is
 * the more annoying of the two mistakes.
 */
let firstRun = false;

let workspaceRoot: string | null = null;
let rememberedWorkspace: string | null = null;
let panes: PaneState = { ...defaultPaneState(), sidebarVisible: false, railVisible: false };
let workspaceFiles: FileNode[] = [];
let quickOpen: (() => void) | null = null;
let preferencesPage: ReturnType<typeof createPreferencesPage> | null = null;
let themeNames: string[] = [];
let activeThemeName = "";
let activeThemeCss = "";
const themeSchemes = new Map<string, ColorScheme>();
function themeScheme(name: string, values = preferences): ColorScheme {
  return themeSchemes.get(name) ?? (name === values.darkTheme ? "dark" : name === values.lightTheme ? "light" : externalThemeScheme(name));
}
function themeForAppearance(values: DeskPreferences, palette: ColorScheme): string {
  if (!values.customTheme || academicTheme(values.customTheme) || themeScheme(values.customTheme, values) === palette) return values.customTheme;
  const remembered = palette === "dark" ? values.darkTheme : values.lightTheme;
  return remembered && themeScheme(remembered, values) === palette ? remembered : "";
}
let appMenu: AppMenu | null = null;
let unwatch: UnlistenFn | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let sessionTimer: ReturnType<typeof setTimeout> | null = null;

let loading = false; // suppress the dirty flag during a *synchronous* load

/** Pending per-path reconciles — sync daemons emit bursts (write, chmod, touch). */
const reconcileTimers = new Map<string, ReturnType<typeof setTimeout>>();
const watchingReconcile = new Set<string>();
const pendingReconcile = new Set<string>();

function queueExternalReconcile(path: string): void {
  if (watchingReconcile.has(path)) {
    pendingReconcile.add(path);
    return;
  }
  if (reconcileTimers.has(path)) return;
  reconcileTimers.set(path, setTimeout(() => {
    reconcileTimers.delete(path);
    const tab = tabs.byPath(path);
    if (!tab) return;
    watchingReconcile.add(path);
    void reconcile(tab).catch(reportError).finally(() => {
      watchingReconcile.delete(path);
      if (pendingReconcile.delete(path)) queueExternalReconcile(path);
    });
  }, 250));
}
/**
 * Bumped whenever a path is removed on disk. A reconcile captures the count when
 * it starts and discards its result if it changed, so a merge still awaiting IPC
 * when the deletion lands cannot strand the tab in an `error` divergence that
 * nothing will ever clear (no further watcher events arrive for a dead path).
 */
const removalEpoch = new Map<string, number>();

function quickFiles(): QuickEntry[] {
  const paths = new Map<string, QuickEntry>();
  const add = (path: string, name = basename(path)) => paths.set(path, { path, name });
  for (const tab of tabs.list()) if (tab.path) add(tab.path, tab.name);
  recentFiles.forEach((path) => add(path));
  const visit = (nodes: readonly FileNode[]) => {
    for (const node of nodes) {
      if (node.is_dir) visit(node.children);
      else add(node.path, node.name);
    }
  };
  visit(workspaceFiles);
  return [...paths.values()];
}

function basename(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

let statusTimer: number | undefined;
function setStatus(msg: string, duration = 2500): void {
  const el = document.querySelector<HTMLElement>("#status");
  if (!el) return;
  window.clearTimeout(statusTimer);
  el.textContent = msg;
  el.toggleAttribute("data-visible", Boolean(msg));
  if (msg) statusTimer = window.setTimeout(() => el.removeAttribute("data-visible"), duration);
}

/**
 * A status message with one inline action — currently Undo, after a delete.
 *
 * It lives in the status bar rather than a toast because it must not steal
 * focus or cover anything: the user just deleted a file and may be about to
 * click another. The next `setStatus` clears it, which is the dismissal — and
 * missing the button costs nothing, since the file is sitting in `.trash/`
 * either way. This is an affordance for the common case, not the safety net;
 * the safety net is that the delete was never destructive.
 */
function setStatusWithAction(msg: string, label: string, onAction: () => void): void {
  const el = document.querySelector("#status");
  if (!el) return;
  setStatus(`${msg} `, 10000);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "status-action";
  btn.textContent = label;
  btn.addEventListener("click", () => {
    setStatus(""); // one action, one use — a second click would restore twice
    onAction();
  });
  el.append(btn);
}

function updateTitle(): void {
  const tab = tabs.active();
  const title = tab ? `${tab.name}${tab.dirty ? " *" : ""} · Inklite` : "Inklite";
  if (document.title !== title) {
    document.title = title;
    const caption = document.getElementById("window-title");
    if (caption) {
      caption.hidden = !tab;
      if (tab) {
        const dot = tab.name.lastIndexOf(".");
        const stemEnd = dot > 0 && dot < tab.name.length - 1 ? dot : tab.name.length;
        const suffix = tab.name.slice(stemEnd) + (tab.dirty ? " *" : "");
        caption.querySelector(".desk-window-filename")!.textContent = tab.name.slice(0, stemEnd);
        caption.querySelector(".desk-window-file-suffix")!.textContent = suffix;
        caption.title = tab.name + (tab.dirty ? " *" : "");
      }
    }
    void desk.setWindowTitle(title).catch(() => {});
  }
  sidebar.setActivePath(tab?.path ?? null);
}

/**
 * The BOM and front-matter block of the document currently in the editor, held
 * aside so they never become ProseMirror content (§3 — with no front-matter
 * plugin, a YAML block parses as rule/paragraph/list and a trailing key is
 * absorbed into the previous list item, silently invalidating it).
 *
 * Only the *live* document needs this. There is one shared editor, and every
 * `serializeEditor` call is for whatever `loadIntoEditor` last put in it — the
 * call sites that name a non-active tab are all guarded by an `active()` check —
 * so this mirrors the editor the same way `editor` itself is a single instance.
 * Nothing per-tab is stored on purpose: `tab.content` remains the *whole file*,
 * so re-activating a tab simply re-splits it, and merge, snapshots, recovery,
 * session and export keep operating on complete bytes.
 */
let liveSplit: SplitFile = { bom: "", frontMatter: null, body: "" };

// Format-aware bridges to the two canonical serializers (§3.2). The active tab's
// `format` decides which one runs; everything else (tabs, save, session) is shared.
let liveCache: string | null = null;
let liveFormat: DocFormat = "markdown";

function loadIntoEditor(content: string, format: DocFormat, caret: "keep" | "start" = "keep"): void {
  const before: CaretSnapshot | "start" = caret === "keep" ? caretOf(editor) : "start";
  documentEpoch++;
  liveFormat = format;
  liveCache = content;
  loading = true;
  try {
    if (format === "html") {
      liveSplit = { bom: "", frontMatter: null, body: content };
      htmlToDoc(editor, content);
    } else {
      liveSplit = splitFrontMatter(content);
      markdownToDoc(editor, liveSplit.body);
    }
    resetHistory(editor, before);
    setSoftBreaks(editor, format === "markdown" && preferences.preserveSoftBreaks);
    renderFrontMatter();
    sourceMode?.load(content, format === "markdown");
    searchBar?.refresh();

  } finally {
    loading = false;
  }
}

function refreshEditorFromDisk(content: string, format: DocFormat): void {
  const scroller = editorScroller();
  const scrollTop = scroller?.scrollTop ?? 0;
  const previous = liveSplit;
  if (sourceMode) {
    loading = true;
    try {
      liveCache = content;
      liveSplit = format === "markdown" ? splitFrontMatter(content) : { bom: "", frontMatter: null, body: content };
      sourceMode.replaceFromDisk(content);
      if (previous.frontMatter?.text !== liveSplit.frontMatter?.text) renderFrontMatter();
    } finally {
      loading = false;
    }
  } else if (format === "markdown") {
    const next = splitFrontMatter(content);
    loading = true;
    try {
      editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        const doc = view.state.doc;
        const tail = plainTailRefresh(previous.body, next.body, doc);
        let parsed;
        if (tail) {
          const paragraph = view.state.schema.nodes.paragraph;
          const nodes = tail.map((text) => paragraph.create(null, view.state.schema.text(text)));
          const prefix = doc.content.cut(0, doc.content.size - doc.lastChild!.nodeSize);
          parsed = doc.copy(prefix.append(Fragment.fromArray(nodes)));
        } else {
          parsed = ctx.get(parserCtx)(next.body);
        }
        if (!parsed) return;
        const start = view.state.doc.content.findDiffStart(parsed.content);
        if (start === null) return;
        const end = view.state.doc.content.findDiffEnd(parsed.content);
        if (!end) return;
        const overlap = Math.max(0, start - Math.min(end.a, end.b));
        view.dispatch(view.state.tr.replace(start, end.a + overlap, parsed.slice(start, end.b + overlap))
          .setMeta("addToHistory", false));
      });
      liveCache = content;
      liveSplit = next;
      if (previous.frontMatter?.text !== next.frontMatter?.text) renderFrontMatter();
      searchBar?.refresh();
    } catch {
      loadIntoEditor(content, format);
    } finally {
      loading = false;
    }
  } else {
    loadIntoEditor(content, format);
  }
  if (scroller && scroller.scrollTop !== scrollTop) scroller.scrollTop = scrollTop;
}

function renderFrontMatter(): void {
  const details = document.querySelector<HTMLDetailsElement>("#desk-frontmatter")!;
  const front = liveSplit.frontMatter;
  details.hidden = !front;
  details.open = false;
  if (front) {
    details.querySelector("summary")!.textContent = `文档元数据 · ${front.format.toUpperCase()}`;
    details.querySelector("pre")!.textContent = front.inner.trimEnd();
  }
}

function editFrontMatter(): void {
  if (sourceMode || liveFormat !== "markdown") return;
  const existing = liveSplit.frontMatter;
  const newline = liveSplit.body.includes("\r\n") && !/(?<!\r)\n/.test(liveSplit.body) ? "\r\n" : "\n";
  const front = existing ?? splitFrontMatter(`---${newline}---${newline}${newline}`).frontMatter!;
  const epoch = documentEpoch;
  const dialog = document.querySelector<HTMLDialogElement>("#desk-frontmatter-dialog")!;
  dialog.querySelector("h2")!.textContent = existing ? "编辑文档元数据" : "添加 YAML 元数据";
  const input = dialog.querySelector("textarea")!;
  input.defaultValue = front.inner.replace(/\r\n?/g, "\n");
  input.value = input.defaultValue;
  input.setCustomValidity("");
  input.oninput = () => input.setCustomValidity("");
  dialog.querySelector("form")!.onsubmit = (event) => {
    if (epoch !== documentEpoch || existing !== liveSplit.frontMatter || sourceMode) {
      event.preventDefault();
      input.setCustomValidity("当前文档已变化。草稿仍保留在此窗口。");
      input.reportValidity();
      return;
    }
    const next = replaceFrontMatterInner(front, input.value);
    if (existing && next === front) return;
    if (!next) {
      event.preventDefault();
      input.setCustomValidity("请检查元数据的边界，避免在内容中添加分隔线或在开头留空行。");
      input.reportValidity();
      return;
    }
    liveSplit.frontMatter = next;
    onEditorChange();
    renderFrontMatter();
    document.querySelector<HTMLDetailsElement>("#desk-frontmatter")!.open = true;
  };
  showDeskDialog(dialog);
}

function serializeEditor(format: DocFormat): string {
  if (format === liveFormat) {
    if (sourceMode) return sourceMode.read();
    if (liveCache !== null) return liveCache;
  }
  if (sourceMode) reparseSource();
  const content = format === "html"
    ? docToHtml(editor)
    : joinFrontMatter({ ...liveSplit, body: docToMarkdown(editor) });
  if (format === liveFormat) liveCache = content;
  return content;
}

/** Map a file path's extension to its canonical editor format. */
function formatForPath(path: string): DocFormat {
  return /\.html?$/i.test(path) ? "html" : "markdown";
}

function onEditorChange(): void {
  if (loading) return;
  liveCache = null;
  const active = tabs.active();
  if (!active) return;
  tabRevisions.set(active, (tabRevisions.get(active) ?? 0) + 1);
  if (!active.dirty) {
    tabs.setDirty(active.id, true);
    updateTitle();
  }
  statusBar?.refresh();
  if (panes.railVisible && panes.railTab === "outline") {
    window.clearTimeout(outlineTimer);
    outlineTimer = window.setTimeout(() => outline?.refresh(), 300);
  }
  autosave?.notifyChange();
}// ---- Tab lifecycle: keep editor and per-tab buffers in sync ----------------

/** The element that scrolls the writing surface — shared by every tab. */
function editorScroller(): HTMLElement | null {
  return document.querySelector<HTMLElement>("#editor");
}

function onDeactivate(tab: TabState): void {
  closeTableDialog();
  if (!sourceMode) flushMath(editor, { close: true });
  tab.content = serializeEditor(tab.format);
  tab.scrollTop = editorScroller()?.scrollTop ?? 0;
}

function onActivate(tab: TabState): void {
  loadIntoEditor(tab.content, tab.format, "start");
  // The scroller is shared, so without this a newly opened note inherited the
  // previous tab's offset and opened halfway down. New tabs start at the top.
  const scroller = editorScroller();
  if (scroller) scroller.scrollTop = tab.scrollTop ?? 0;
  updateTitle();

  statusBar?.refresh();
  outline?.refresh();
  refreshHistory();
  scheduleSessionSave();
  renderConflictBar(); // the banner is per-tab, so it re-renders on every switch
  updateTabRow();
}

function independentDocuments(fromOutside = false): boolean {
  return desk.supportsDocumentWindows() && preferences.documentMode === "windows"
    && (fromOutside || workspaceRoot === null);
}

function updateTabRow(): void {
  // Keep existing tabs reachable when switching how new documents open.
  document.getElementById("tabrow")!.hidden = independentDocuments() && tabs.list().length < 2;
}

function canReuseWindow(): boolean {
  if (tabs.list().length > 1) return false;
  const active = tabs.active();
  return !active || (!active.path && !active.dirty && !tabRevisions.has(active));
}

// Never `window.confirm` here: tauri-plugin-dialog replaces it with an *async*
// function, so `confirm(...)` is a Promise — always truthy — and the guard used
// to discard the tab without waiting for (or even showing) the answer.
async function onCloseRequest(tab: TabState): Promise<void> {
  if (independentDocuments() && tabs.list().length === 1) {
    await desk.closeCurrentWindow();
    return;
  }
  if (!sourceMode && tabs.active()?.id === tab.id) flushMath(editor);
  if (tab.dirty && !(await confirmDiscard(`放弃「${tab.name}」中尚未保存的修改？`))) return;
  if (!tabs.list().includes(tab)) return;
  if (tabs.active()?.id === tab.id) closeTableDialog();
  tabs.close(tab.id);
  if (tab.path) {
    releaseDocumentWatch(tab.path);
    await desk.releaseDocumentPath(tab.path);
  }
  updateTabRow();
  if (!tabs.active()) {
    openDocument(null, "未命名", ""); // never leave zero tabs
  }
  updateTitle();
  autosave?.notifyChange();
  scheduleSessionSave();
}

// ---- Open / save -----------------------------------------------------------

function openDocument(
  path: string | null,
  name: string,
  content: string,
  format: DocFormat = "markdown",
): void {
  tabs.open({ path, name, content, format });
  updateTitle();
}

function openPath(path: string, fromOutside = false): Promise<void> {
  const pending = openQueue.then(() => {
    const independent = independentDocuments(fromOutside);
    const reuseWindow = (!fromOutside || workspaceRoot === null) && canReuseWindow();
    if (tabs.byPath(path) || !independent || reuseWindow) {
      return loadPath(path, independent);
    }
    return desk.openDocumentWindow(path).then(() => {});
  });
  openQueue = pending.catch(() => {});
  return pending;
}

async function loadPath(path: string, replaceBlank = false): Promise<void> {
  const claim = await desk.claimDocumentWindow(path);
  if (!claim.claimed) return;
  path = claim.existingPath ?? path;
  const existing = tabs.byPath(path);
  if (existing) {
    tabs.setActive(existing.id);
    updateTitle();
    // Focusing an already-open tab still counts as reaching for the file, so it
    // moves to the front of the recent list.
    rememberRecent(existing.path ?? path);
    return;
  }
  const blank = replaceBlank && canReuseWindow() ? tabs.active() : undefined;
  try {
    const file = await openFile(path);
    // A user can begin editing an untitled buffer while the file is read.
    if (blank && !canReuseWindow()) {
      await desk.releaseDocumentPath(path);
      await desk.openDocumentWindow(path);
      return;
    }
    openDocument(file.path, basename(file.path), file.content, formatForPath(file.path));
    if (blank) tabs.close(blank.id);
    updateTabRow();
  } catch (e) {
    // The editor could not load it. TabManager has already put the previous tab
    // back; the new tab never became active, holds exactly what is on disk, and
    // can never be opened — so drop it rather than leave a dead tab whose click
    // only fails again. The caller reports the error.
    const failed = tabs.byPath(path);
    if (failed && failed.id !== tabs.active()?.id && !failed.dirty) tabs.close(failed.id);
    await desk.releaseDocumentPath(path);
    throw e;
  }
  rememberRecent(path);
  await watchDocumentFolder(path);
  setStatus(`已打开 ${basename(path)}`);
}

/**
 * `openPath` for the fire-and-forget callers (sidebar click, a second launch, a
 * drop). Awaited there, a failure was an unhandled rejection: clicking a note
 * the editor could not load did nothing at all, with no message.
 */
async function openPathOrReport(path: string, fromOutside = false): Promise<boolean> {
  try {
    await openPath(path, fromOutside);
    return true;
  } catch (e) {
    setStatus(`打开失败：${String(e)}`);
    return false;
  }
}

async function doOpenFile(): Promise<void> {
  try {
    const path = await pickFileToOpen();
    if (path) await openPath(path);
  } catch (e) {
    setStatus(`打开失败：${String(e)}`);
  }
}

async function doOpenFolder(): Promise<void> {
  try {
    const path = await pickFolder();
    if (!path) return;
    await loadWorkspace(path);
    setPanes({ ...panes, sidebarVisible: true, railVisible: false, lastOpened: "sidebar" });
  } catch (e) {
    setStatus(`打开文件夹失败：${String(e)}`);
  }
}

async function loadWorkspace(path: string): Promise<void> {
  const tree = await openFolder(path);
  workspaceRoot = rememberedWorkspace = path;
  workspaceFiles = tree;
  updateTabRow();
  sidebar.setRoot(basename(path), tree, path);
  sidebar.setActivePath(tabs.active()?.path ?? null);
  setStatus(`已打开文件夹 ${basename(path)}`);

  await startWatching(path);
  scheduleSessionSave();
}

async function startWatching(path: string, documentOnly = false): Promise<void> {
  if (!unwatch) unwatch = await onWorkspaceChange(handleWorkspaceChange);
  await watchFolder(path, documentOnly);
}

function containingFolder(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

async function watchDocumentFolder(path: string): Promise<void> {
  if (workspaceRoot && isAtOrUnder(path, workspaceRoot)) return;
  const folder = containingFolder(path);
  if (folder) await startWatching(folder, true).catch(() => {});
}

function releaseDocumentWatch(path: string): void {
  const folder = containingFolder(path);
  if (folder && !tabs.list().some((tab) => tab.path && containingFolder(tab.path) === folder)) {
    void unwatchDocumentFolder(folder).catch(() => {});
  }
}

const pendingWrites = new Map<string, Promise<void>>();

async function writeBuffer(path: string, content: string, expected?: { contents: string | null }): Promise<void> {
  const previous = pendingWrites.get(path);
  const pending = (previous ? previous.catch(() => {}) : Promise.resolve()).then(async () => {
    if (!await saveFile(path, content, expected)) {
      queueExternalReconcile(path);
      throw new Error("文件在保存前已被其他程序更新，当前编辑仍保留");
    }
  });
  pendingWrites.set(path, pending);
  try {
    await pending;
  } finally {
    if (pendingWrites.get(path) === pending) pendingWrites.delete(path);
  }
}

async function persistActive(path: string): Promise<void> {
  const tab = tabs.active();
  if (!tab) return;
  const content = serializeEditor(tab.format);
  const revision = tabRevisions.get(tab);
  if (content !== tab.base || tab.removedOnDisk || pendingWrites.has(path)) {
    await writeBuffer(path, content, { contents: tab.removedOnDisk ? null : tab.base });
  }
  const stillCurrent = tabRevisions.get(tab) === revision;
  if (stillCurrent) tab.content = content;
  tabs.setRemovedOnDisk(tab.id, false); // whatever was gone, this write recreated
  // What we just wrote is what is on disk — the merge base for the next
  // external change, and what makes our own watcher event report `unchanged`.
  tabs.setBase(tab.id, content);
  recoveredTabs.delete(tab);
  if (stillCurrent) tabs.setDirty(tab.id, false);
  updateTitle();
  setStatus(`已保存 ${basename(path)}`);
  autosave?.notifyChange();
  refreshHistory(); // a save just created a new version
}

/**
 * Re-check one tab against disk and report whether it may now be written.
 *
 * The order is the whole point: reconcile FIRST, then consult `blocksWrite`.
 * Refusing on the stale flag first would trap any tab whose divergence came from
 * a path the watcher never reports — a network share, a FUSE mount, a file
 * outside the watched workspace root — with no exit at all: the banner says
 * saving is paused until the file can be read again, and nothing would ever
 * unpause it. Reconciling first gives every write the chance to clear a stale
 * divergence: a read that has since started working, an external edit that was
 * reverted, or a deletion (which reconcile answers by recreating on save).
 *
 * This costs one extra read per save, and it is where the feature's guarantee
 * actually lives. The watcher is an optimization — it drops and coalesces events
 * on precisely the setups this branch exists to support.
 */
async function recheckBeforeWrite(tab: TabState): Promise<boolean> {
  await reconcile(tab);
  return !blocksWrite(tab);
}

async function doSave(): Promise<void> {
  if (!sourceMode) flushMath(editor);
  const tab = tabs.active();
  if (!tab) return;
  if (!tab.path) {
    // An Untitled draft has nothing on disk to diverge from — Save As is exempt.
    await doSaveAs();
    return;
  }
  if (!(await recheckBeforeWrite(tab))) {
    renderConflictBar();
    setStatus(`${tab.name} 已在磁盘中修改，请先处理冲突提示再保存`);
    return;
  }
  try {
    if (tabs.active()?.id === tab.id) {
      await persistActive(tab.path);
    } else {
      // The user switched tabs while we re-checked disk, so the editor no longer
      // holds this document and `persistActive` would write the wrong bytes to
      // this path. `onDeactivate` flushed the buffer on the way out — write that.
      if ((await saveTabsToDisk([tab])) > 0) {
        updateTitle();
        setStatus(`已保存 ${tab.name}`);
      }
    }
  } catch (e) {
    setStatus(`保存失败：${String(e)}`);
  }
}

/**
 * Save the given path-backed tabs atomically (dirty filtering is the caller's).
 *
 * The divergence check here is the last line of defence, not the first: callers
 * reconcile before selecting, so anything still diverged at this point has been
 * re-checked against disk and genuinely needs the user. Refusing silently would
 * be worse than not refusing at all, so each skip says so.
 */
async function saveTabsToDisk(list: readonly TabState[]): Promise<number> {
  let saved = 0;
  for (const tab of list) {
    if (!tab.path) continue;
    if (blocksWrite(tab)) {
      setStatus(`已跳过 ${tab.name}，磁盘文件已发生变化`);
      continue;
    }
    try {
      const content = tab.id === tabs.active()?.id ? serializeEditor(tab.format) : tab.content;
      const revision = tabRevisions.get(tab);
      if (content !== tab.base || pendingWrites.has(tab.path)) {
        await writeBuffer(tab.path, content, { contents: tab.removedOnDisk ? null : tab.base });
      }
      tabs.setBase(tab.id, content);
      recoveredTabs.delete(tab);
      tabs.setRemovedOnDisk(tab.id, false);
      if (tabRevisions.get(tab) === revision) {
        tab.content = content;
        tabs.setDirty(tab.id, false);
      }
      saved++;
    } catch (e) {
      setStatus(`保存 ${tab.name} 失败：${String(e)}`);
    }
  }
  return saved;
}

/** Serialize the live editor into the active tab's buffer (before snapshotting). */
function captureActiveBuffer(): void {
  const active = tabs.active();
  if (!active?.dirty) return;
  active.content = serializeEditor(active.format);
  statusBar?.refresh();
  if (!active.diverged && !active.removedOnDisk && active.content === active.base) {
    tabs.setDirty(active.id, false);
    updateTitle();
  }
}

/**
 * Reconcile every dirty, path-backed tab against disk and return the subset that
 * may now be written. Shared by Save All and autosave — the two bulk writers.
 *
 * Two things make this more than a loop.
 *
 * The active buffer is re-captured *between* passes and again at the end.
 * `captureActiveBuffer` runs once, then N sequential IPC round-trips happen;
 * anything typed during them is on screen but not in `tab.content`, so writing
 * the stale buffer and then clearing `dirty` would strand those keystrokes
 * nowhere — not on disk, not in the journal, and with the close guard silent.
 *
 * And nothing is returned that was not itself reconciled. A tab can *enter* the
 * dirty set while we await, and writing it unchecked is exactly the hole this
 * task exists to close; a second pass picks those up. Two passes, not a loop to
 * a fixed point: anything that only turns dirty during the second pass is left
 * for the next round, which costs a delay and never a keystroke.
 */
async function reconcileWritableTabs(): Promise<{
  writable: TabState[];
  blocked: number;
  removed: string[];
}> {
  const reconciled = new Set<string>();
  for (let pass = 0; pass < 2; pass++) {
    captureActiveBuffer();
    const pending = selectDirtySaved(tabs.list()).filter((t) => !reconciled.has(t.id));
    if (pending.length === 0) break;
    for (const tab of pending) {
      reconciled.add(tab.id);
      await reconcile(tab);
    }
  }
  captureActiveBuffer(); // the last reconcile awaited too
  const candidates = selectDirtySaved(tabs.list());
  return {
    // `selectSavable`'s rule, plus "we re-checked this one ourselves".
    writable: selectSavable(candidates).filter((t) => reconciled.has(t.id)),
    blocked: candidates.filter(blocksWrite).length,
    removed: selectRemovedOnDisk(candidates).map((t) => t.name),
  };
}

/** Save every dirty, file-backed tab (Untitled tabs need Save As and are skipped). */
async function doSaveAll(): Promise<void> {
  if (!sourceMode) flushMath(editor);
  // Save All is the real clobber vector: it loops every dirty tab, so a
  // background tab that diverged an hour ago, or one outside the watched root
  // that never gets an event at all, would otherwise be overwritten with no
  // prompt ever shown. It also refuses to *recreate* a file that vanished — the
  // rename-resurrection case `selectSavable` documents. A focused File → Save
  // still recreates it.
  const { writable, blocked, removed } = await reconcileWritableTabs();
  const saved = await saveTabsToDisk(writable);
  updateTitle();
  autosave?.notifyChange();
  renderConflictBar();
  // Say what was skipped, and what to do about it.
  const message = describeSaveAll(saved, blocked, removed);
  if (message) setStatus(message);
}

/**
 * Save As is exempt from the divergence check by design. A *new* path has no
 * shared history to diverge from, and Save As *over* an existing file is an
 * overwrite the user explicitly chose in the native dialog. Checking here would
 * block a legitimate first write and make the dialog behave unpredictably.
 */
async function doSaveAs(): Promise<void> {
  if (!sourceMode) flushMath(editor);
  const tab = tabs.active();
  if (!tab) return;
  let reserved: string | undefined;
  try {
    const suggested = tab.path ? basename(tab.path) : tab.format === "html" ? "untitled.html" : "untitled.md";
    const selected = await pickSavePath(suggested, tab.format);
    if (!selected || tabs.active()?.id !== tab.id) return;
    const claim = await desk.claimDocumentWindow(selected);
    const path = claim.existingPath ?? selected;
    const existing = tabs.byPath(path);
    if (!claim.claimed || (existing && existing !== tab)) {
      setStatus("目标文件已经打开，请选择其他路径");
      return;
    }
    if (path !== tab.path) reserved = path;
    if (tabs.active()?.id !== tab.id) return;
    // Serialize for the extension chosen, not the one the tab had: both
    // formats come off the same document, so Save As is also the conversion.
    const format = formatForPath(path);
    const converted = format !== tab.format;
    // HTML exports omit Markdown front matter.
    const frontMatter = sourceMode && tab.format === "markdown" ? splitFrontMatter(sourceMode.read()).frontMatter : liveSplit.frontMatter;
    const omitsFrontMatter = format === "html" && frontMatter !== null;
    const content = serializeEditor(format);
    const revision = tabRevisions.get(tab);
    await writeBuffer(path, content, path === tab.path ? { contents: tab.removedOnDisk ? null : tab.base } : undefined);
    const stillCurrent = tabRevisions.get(tab) === revision;
    if (omitsFrontMatter || (converted && !stillCurrent)) {
      setStatus(`已导出 ${basename(path)}，原文档仍可继续编辑`);
      return;
    }
    tab.format = format;
    if (stillCurrent) tab.content = content;
    tabs.setBase(tab.id, content);
    const previousPath = tab.path;
    tabs.setPath(tab.id, path, basename(path));
    recoveredTabs.delete(tab);
    reserved = undefined;
    if (previousPath && previousPath !== path) {
      releaseDocumentWatch(previousPath);
      void desk.releaseDocumentPath(previousPath).catch(reportError);
    }
    void watchDocumentFolder(path);
    rememberRecent(path);
    if (stillCurrent) tabs.setDirty(tab.id, false);
    if (tabs.active()?.id === tab.id) {
      if (converted) loadIntoEditor(content, format);
      else imageBridge.refresh();
    }
    // Any divergence — or removal — belonged to the *old* path. Carrying it over
    // would block every future save of a file that has just been written
    // cleanly, with a banner about a conflict on a file this tab no longer
    // points at.
    tabs.setDiverged(tab.id, null);
    tabs.setRemovedOnDisk(tab.id, false);
    renderConflictBar();
    updateTitle();
    refreshHistory(); // the panel was still listing the old path's versions
    setStatus(`已保存 ${basename(path)}`);
    autosave?.notifyChange();
    if (workspaceRoot && path.startsWith(workspaceRoot)) scheduleSidebarRefresh();
    scheduleSessionSave(); // the tab now has a path — make it restorable
  } catch (e) {
    setStatus(`保存失败：${String(e)}`);
  } finally {
    if (reserved && !tabs.byPath(reserved)) await desk.releaseDocumentPath(reserved).catch(reportError);
  }
}

async function doNew(): Promise<void> {
  if (independentDocuments()) {
    await desk.openDocumentWindow();
    return;
  }
  openDocument(null, "未命名", "");
  setStatus("新建文档");
}

// ---- Workspace file operations (ROADMAP Movement II.12) ---------------------
//
// The rules live in Rust (`crates/fileops` validates and refuses to clobber;
// `trashbin` soft-deletes) and the UX lives in `ui/sidebar.ts`. What is here is
// the part neither of them can own: keeping the *open tabs* consistent with
// what just happened on disk.
//
// That is the §3 surface of this feature. A rename moves the file out from under
// every tab pointing into it, and the watcher reports it as a delete followed by
// a create — the exact shape `removedOnDisk` exists to catch. Left alone, the
// tab would decide its file had vanished and offer to recreate it, resurrecting
// the old note beside its new name.

/**
 * Create a note and open it.
 *
 * Opening is the point: creating a file the user then has to find in the tree
 * is a worse New Note than the Untitled buffer they already have. Rejections
 * propagate — the sidebar keeps the name field open and shows the message.
 */
async function doCreateNote(dir: string, name: string): Promise<void> {
  if (!workspaceRoot) throw new Error("请先打开文件夹。");
  const path = await createNote(workspaceRoot, dir, name);
  scheduleSidebarRefresh();
  await openPath(path);
  // A new note is for writing in. Focus would otherwise stay on the name field
  // that is about to be removed, and the first keystrokes went nowhere. (The
  // sidebar is `busy` until this resolves, so the blur is not read as a cancel.)
  editor.action((ctx) => ctx.get(editorViewCtx).focus());
  setStatus(`已创建 ${basename(path)}`);
}

async function doCreateFolder(parent: string, name: string): Promise<void> {
  if (!workspaceRoot) throw new Error("请先打开文件夹。");
  await createFolder(workspaceRoot, parent, name);
  scheduleSidebarRefresh();
  setStatus(`已创建 ${name}`);
}

/**
 * Rename a note or folder, and move every affected tab with it.
 *
 * Three things have to happen together, and the order matters:
 *
 * 1. **Re-point the tabs**, including every tab *underneath* a renamed folder.
 * 2. **Bump the removal epoch** for each old path. A `reconcile` may already be
 *    in flight against the old path; it captured that path before its await and
 *    would apply its verdict — "missing", most likely — to a tab that has since
 *    moved. This is the same guard the watcher's remove branch uses.
 * 3. **Clear `removedOnDisk`**, because the watcher's delete event for the old
 *    path may have landed while the rename was in flight. Steps 1–3 run in one
 *    synchronous block after the await, so no event can interleave between them.
 *
 * `base` is deliberately *not* reset: a rename does not change a single byte, so
 * the merge base is still exactly right and re-reading would only invite a race.
 */
async function doRenameEntry(path: string, newName: string): Promise<void> {
  if (!workspaceRoot) throw new Error("请先打开文件夹。");
  const newPath = await renameEntry(workspaceRoot, path, newName);

  for (const tab of tabs.list()) {
    const old = tab.path;
    if (old === path) applyDocumentRename(old, newPath);
    else if (old && isAtOrUnder(old, path) && old.startsWith(path)) {
      applyDocumentRename(old, newPath + old.slice(path.length));
    }
  }

  scheduleSidebarRefresh();
  setStatus(`已重命名为 ${basename(newPath)}`);
}

function applyDocumentRename(from: string, to: string): void {
  const tab = tabs.byPath(from);
  if (!tab || from === to) return;

  // Cancel queued reconciliation and invalidate any read still using the old path.
  clearTimeout(reconcileTimers.get(from));
  reconcileTimers.delete(from);
  removalEpoch.set(from, (removalEpoch.get(from) ?? 0) + 1);
  tabs.setPath(tab.id, to, basename(to));
  tabs.setRemovedOnDisk(tab.id, false);
  dropRecent(from);
  rememberRecent(to);

  updateTitle();
  imageBridge.refresh();
  refreshHistory();
  renderConflictBar();
  autosave?.notifyChange();
  scheduleSessionSave();
  releaseDocumentWatch(from);
  void watchDocumentFolder(to);
}

/**
 * Soft-delete a note or folder, and offer to undo it.
 *
 * The delete is reversible by construction — `trashbin` moves the file into the
 * workspace `.trash/` rather than unlinking it — so this asks nothing in the
 * ordinary case, and offers Undo instead. The one thing trash cannot bring back
 * is an *unsaved buffer*, so that is the one case that stops and asks.
 */
async function doDeleteEntry(path: string, isDir: boolean): Promise<void> {
  if (!workspaceRoot) return;
  const affected = tabs
    .list()
    .filter((t) => t.path !== null && (isDir ? isAtOrUnder(t.path, path) : t.path === path));

  const unsaved = affected.filter((t) => t.dirty);
  if (unsaved.length > 0) {
    const names = unsaved.map((t) => t.name).join(", ");
    const verb = unsaved.length === 1 ? "has" : "have";
    const ok = await confirmDiscard(
      `${names} ${verb} unsaved changes that trash cannot bring back. Delete anyway?`,
    );
    if (!ok) return;
  }

  let entry: TrashEntry;
  try {
    entry = await moveToTrash(workspaceRoot, path);
  } catch (e) {
    setStatus(`删除失败：${String(e)}`);
    return;
  }

  // Closed only after the move succeeded — a failed delete must not also cost
  // the user their open tab.
  for (const tab of affected) {
    if (tab.path) {
      removalEpoch.set(tab.path, (removalEpoch.get(tab.path) ?? 0) + 1);
      // Offering a deleted note in Open Recent is offering a failure; restoring
      // it from trash re-opens it and puts it back at the front.
      dropRecent(tab.path);
    }
    tabs.close(tab.id);
    if (tab.path) {
      releaseDocumentWatch(tab.path);
      await desk.releaseDocumentPath(tab.path).catch(reportError);
    }
  }
  if (!tabs.active()) openDocument(null, "未命名", "");
  updateTabRow();
  autosave?.notifyChange();
  if (!isDir) dropRecent(path); // deleted without ever being opened
  scheduleSidebarRefresh();
  updateTitle();
  renderConflictBar();
  scheduleSessionSave();
  setStatusWithAction(`已将 ${entry.name} 移入废纸篓`, "撤销", () => void undoDelete(entry));
}

async function undoDelete(entry: TrashEntry): Promise<void> {
  if (!workspaceRoot) return;
  try {
    const path = await restoreFromTrash(workspaceRoot, entry.id);
    scheduleSidebarRefresh();
    setStatus(`已恢复 ${basename(path)}`);
  } catch (e) {
    // `restore` refuses rather than clobbers when something has reappeared at
    // the path, so the file is still safe in `.trash/` — say so, because the
    // difference between "not restored" and "lost" is the whole point.
    setStatus(`恢复 ${entry.name} 失败，文件仍在废纸篓中：${String(e)}`);
  }
}

// ---- Pane layout (sidebar + tabbed rail) -----------------------------------
//
// All pane decisions live in `panes.ts` as value transforms; this half only
// writes the result to the DOM and schedules a save. The split is what lets the
// interesting behaviour — toggle semantics, restore clamping, the migration off
// the two-rail era — be gated headlessly (§8).

/** Push the current pane state into the DOM. */
function applyPanes(widthOnly = false): void {
  const workspace = document.querySelector<HTMLElement>("#workspace");
  const sidebarShell = document.querySelector<HTMLElement>("#desk-sidebar");
  if (!workspace || !sidebarShell) return;

  const open = panes.sidebarVisible || panes.railVisible;
  const panel = panes.railVisible ? panes.railTab : "files";
  const layout = effectiveLayout({ ...panes, sidebarVisible: true, railVisible: false }, window.innerWidth);
  const width = layout.sidebarWidth;
  const innerWidth = `${width}px`;
  const widthChanged = workspace.style.getPropertyValue("--desk-panel-inner-width") !== innerWidth;
  if (widthChanged || !widthOnly) {
    workspace.style.setProperty("--desk-panel-width", `${open ? width : 0}px`);
    workspace.style.setProperty("--desk-panel-inner-width", innerWidth);
    const handle = document.querySelector<HTMLElement>("#resize-sidebar");
    if (handle) syncHandleValue(handle, width, PANE_LIMITS.sidebar);
  }
  if (widthOnly) return;
  workspace.classList.toggle("sidebar-hidden", !open);
  sidebarShell.inert = !open;
  document.querySelector("#btn-toggle-sidebar")?.setAttribute("aria-pressed", String(open));
  for (const [id, view] of [["sidebar-body", "files"], ["outline", "outline"], ["history", "history"]] as const) {
    const el = document.getElementById(id);
    if (el) el.hidden = view !== panel;
  }
  for (const control of sidebarShell.querySelectorAll<HTMLElement>("[data-desk-panel]")) {
    control.setAttribute("aria-pressed", String(control.dataset.deskPanel === panel));
  }
  syncMenuChecks();
}

function setPanes(next: PaneState, persist = true): void {
  panes = { ...next, railWidth: next.sidebarWidth };
  applyPanes();
  if (persist) scheduleSessionSave();
}

function toggleSidebar(): void {
  if (panes.sidebarVisible || panes.railVisible) {
    setPanes({ ...panes, sidebarVisible: false, railVisible: false });
  } else if (panes.lastOpened === "rail") {
    selectRail(panes.railTab);
  } else {
    setPanes({ ...panes, sidebarVisible: true, railVisible: false, lastOpened: "sidebar" });
  }
}

function installResizers(): void {
  const handle = document.querySelector<HTMLElement>("#resize-sidebar");
  if (!handle) return;
  initResizeHandle(handle, "调整侧栏宽度");
  attachResizer(handle, "left", PANE_LIMITS.sidebar, {
    currentWidth: () => panes.sidebarWidth,
    reservedWidth: () => 0,
    onWidth: (width) => setPanes(setSidebarWidth(panes, width, window.innerWidth), false),
    onCollapse: () => setPanes({ ...panes, sidebarVisible: false, railVisible: false }, false),
    onCommit: () => scheduleSessionSave(),
  });
  window.addEventListener("resize", () => applyPanes(true));
}

function selectRail(tab: RailTab, toggle = true): void {
  const next = toggle ? selectRailTab(panes, tab) : { ...panes, railTab: tab, railVisible: true, lastOpened: "rail" as const };
  setPanes({ ...next, sidebarVisible: false });
  if (tab === "history") refreshHistory();
  else if (panes.railVisible) outline?.refresh();
}

/** Point the panel at the active note's current buffer. Skipped while hidden so
 *  it never reads the store needlessly. */
function refreshHistory(): void {
  if (!history || !panes.railVisible || panes.railTab !== "history") return;
  const tab = tabs.active();
  const path = tab?.path ?? null;
  const content = tab ? serializeEditor(tab.format) : "";
  void history.setActive(path, content);
}

/**
 * Full restore flow behind the panel's Restore button. If the active buffer has
 * unsaved edits, save it first (which snapshots that state via the §4 hook), then
 * restore the chosen version and reload the buffer from disk. The watcher event
 * our own write provokes is self-cancelling: `base` is set to the restored bytes
 * below, so reconciling against disk reports `unchanged`.
 */
async function restoreVersion(path: string, hash: string): Promise<void> {
  const tab = tabs.active();
  // Restore is a write path twice over: the pre-restore save writes the buffer,
  // and `restoreSnapshot` then writes the chosen version over the file. Neither
  // may run past an external change the user has not seen (§3).
  if (tab && tab.path === path) {
    if (!(await recheckBeforeWrite(tab))) {
      renderConflictBar();
      setStatus(`${tab.name} 已在磁盘中修改，请先处理冲突提示再恢复版本`);
      return;
    }
    // That re-check awaited. If the user switched tabs during it, the editor no
    // longer holds this document — and `persistActive` re-resolves the *active*
    // tab, so it would write the new tab's bytes to this path and then mark the
    // new tab clean, stranding edits that were never written anywhere. Abort
    // rather than finish the restore against a stale reference.
    if (tabs.active()?.id !== tab.id) {
      setStatus("已切换文档，恢复操作已取消");
      return;
    }
    if (tab.dirty) {
      try {
        await persistActive(path);
      } catch (e) {
        setStatus(`恢复版本前保存失败：${String(e)}`);
        return;
      }
    }
  }
  await restoreSnapshot(path, hash);
  const reloaded = await openFile(path);
  // Two more awaits, so the same switch is possible again — and the restore has
  // now happened on disk, so the tab's buffer must be brought in line whether or
  // not it is on screen. `loadIntoEditor` targets the live editor, so it is the
  // one step gated on the tab still being active (the `reconcile` pattern).
  const target = tabs.byPath(path);
  if (target) {
    target.content = reloaded.content;
    tabs.setBase(target.id, reloaded.content);
    tabs.setDirty(target.id, false);
    if (target.id === tabs.active()?.id) {
      loadIntoEditor(reloaded.content, target.format);
      outline?.refresh();
      statusBar?.refresh();
    }
    updateTitle();
  }
  setStatus(`已恢复 ${basename(path)} 的历史版本`);
}

/**
 * Push every View-menu toggle's state to the native menu. Cheap, idempotent and
 * best-effort: a stale tick is cosmetic, never worth an error over.
 */
let sentMenuChecks = "";
function menuChecks(): Record<string, boolean> {
  const layout = effectiveLayout(panes, window.innerWidth);
  const selectedTheme = academicTheme(activeThemeName)?.action ?? (activeThemeName ? "menu_theme_" + themeNames.indexOf(activeThemeName) : "menu_theme_default");
  const themeIds = ["menu_theme_default", ...academicThemes.map(({ action }) => action), ...themeNames.map((_, i) => `menu_theme_${i}`)];
  return {
    ...Object.fromEntries(themeIds.map((id) => [id, id === selectedTheme])),
    menu_toggle_sidebar: layout.sidebarVisible || layout.railVisible,
    menu_toggle_outline: layout.railVisible && panes.railTab === "outline",
    menu_toggle_history: layout.railVisible && panes.railTab === "history",
    menu_toggle_autosave: autosaveEnabled,
    menu_source: sourceMode !== null,
    menu_html_document: liveFormat === "html",
    menu_has_metadata: liveSplit.frontMatter !== null,
    menu_focus: document.body.classList.contains("desk-focus"),
    menu_typewriter: document.body.classList.contains("desk-typewriter"),
  };
}

function syncMenuChecks(): void {
  if (appMenu) { appMenu.refresh(); return; }
  const checks = menuChecks();
  // applyPanes runs on every resize event; only cross the IPC boundary on a change.
  const key = JSON.stringify(checks);
  if (key === sentMenuChecks) return;
  sentMenuChecks = key;
  void setMenuChecks(checks).catch(() => {
    sentMenuChecks = ""; // let the next call retry
  });
}

function toggleAutosave(): void {
  autosaveEnabled = !autosaveEnabled;
  preferences.autosave = autosaveEnabled;
  storePreferences(preferences);
  syncMenuChecks();
  autosave?.setConfig({ enabled: autosaveEnabled });
  setStatus(autosaveEnabled ? "已开启自动保存" : "已关闭自动保存");
  scheduleSessionSave();
  if (autosaveEnabled) autosave?.notifyChange();
}

// ---- Recent files ----------------------------------------------------------

/**
 * Push the native menu the list it should show.
 *
 * Best-effort: a menu that failed to rebuild is a cosmetic problem, and letting
 * it reject would turn opening a file into a visible error over nothing.
 */
function syncRecentMenu(): void {
  if (appMenu) { appMenu.refresh(); return; }
  void setRecentFiles(recentFiles).then(() => syncWindowTheme(true)).catch(() => {});
}

/** Record a successfully opened file. Called only after the read succeeded. */
function readSharedRecent(fallback: string[]): string[] {
  try {
    const raw = localStorage.getItem(recentKey);
    return raw === null ? fallback : normalizeRecent(JSON.parse(raw));
  } catch {
    return fallback;
  }
}

function storeRecent(next: string[]): void {
  recentFiles = next;
  localStorage.setItem(recentKey, JSON.stringify(next));
  syncRecentMenu();
  scheduleSessionSave();
}

function rememberRecent(path: string): void {
  recentFiles = readSharedRecent(recentFiles);
  const next = pushRecent(recentFiles, path, RECENT_LIMIT);
  // Reopening the file already at the front changes nothing — skip the menu
  // rebuild and the settings write rather than doing both on every tab switch.
  if (next.length === recentFiles.length && next[0] === recentFiles[0]) {
    const same = next.every((p, i) => p === recentFiles[i]);
    if (same) return;
  }
  storeRecent(next);
}

/** Drop an entry whose file turned out to be gone, so it can't fail twice. */
function dropRecent(path: string): void {
  recentFiles = readSharedRecent(recentFiles);
  const next = forgetRecent(recentFiles, path);
  if (next.length === recentFiles.length) return;
  storeRecent(next);
}

function clearRecentFiles(): void {
  storeRecent([]);
  setStatus("已清空最近文件");
}

/**
 * Open the nth recent file.
 *
 * The index comes from the menu id; the list it indexes is this one. A stale
 * index — a menu rebuilt between render and click — resolves to nothing rather
 * than to the wrong file, which is why the bounds check is here and not an
 * assertion.
 */
async function openRecent(index: number): Promise<void> {
  const path = recentFiles[index];
  if (path === undefined) return;
  try {
    await openPath(path);
  } catch {
    // Gone or unreadable. Forget it rather than leaving an entry whose only
    // possible outcome is this same failure.
    dropRecent(path);
    setStatus(`${basename(path)} 打开失败，已从最近文件中移除`);
  }
}

// ---- Opening links ---------------------------------------------------------

/**
 * Ctrl/Cmd-click a link to open it in the default browser.
 *
 * Modifier-required, matching every other editor: in a WYSIWYG surface a plain
 * click has to remain "put the caret here", or a link becomes a place you
 * cannot edit.
 *
 * Web links use the protocol allowlist. Local references go to the document
 * manager or a dedicated viewer, never to the URL opener.
 */
function installLinkOpener(root: HTMLElement): void {
  root.addEventListener("click", (e) => {
    if (e.defaultPrevented || !(e.ctrlKey || e.metaKey)) return;
    const href = linkHrefFrom(e.target);
    if (!href) return;
    e.preventDefault();
    if (!isExternallyOpenable(href)) {
      const ref = localReference(href, tabs.active()?.path);
      if (!ref) {
        setStatus("无法识别链接或当前文档尚未保存。");
      } else if (!ref.line && /\.(md|markdown)$/i.test(ref.path)) {
        void openPathOrReport(ref.path);
      } else {
        void viewReference(ref.path, ref.line).catch((err: unknown) => setStatus(`无法打开本地引用：${String(err)}`));
      }
      return;
    }
    void openExternal(href).catch((err: unknown) => setStatus(`无法打开链接：${String(err)}`));
  });
  installLinkTip(root);
}

/**
 * Hovering a link shows where it goes and how to follow it. Nothing used to:
 * a plain click (correctly) only places the caret, so the one way to open a link
 * was a shortcut the UI never mentioned.
 *
 * The tip lives in <body>, not on the link: a `title` set on the anchor would be
 * a DOM mutation inside the editable, which ProseMirror reads back into the
 * document as the link's own title attribute — an edit nobody made (§3.2).
 */
function installLinkTip(root: HTMLElement): void {
  const tip = document.createElement("div");
  tip.className = "link-tip";
  tip.hidden = true;
  tip.setAttribute("role", "tooltip");
  document.body.append(tip);

  const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? "Cmd" : "Ctrl";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hide = () => {
    clearTimeout(timer);
    tip.hidden = true;
  };

  root.addEventListener("mouseover", (e) => {
    const href = linkHrefFrom(e.target);
    const anchor = e.target instanceof Element ? e.target.closest("a") : null;
    if (!href || !anchor) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      tip.textContent = isExternallyOpenable(href) || localReference(href, tabs.active()?.path)
        ? `${href}（按住 ${modifier} 并单击打开）`
        : `${href}（无法打开此链接）`;
      tip.hidden = false;
      const box = anchor.getBoundingClientRect();
      const left = Math.min(box.left, window.innerWidth - tip.offsetWidth - 8);
      tip.style.left = `${Math.max(8, left)}px`;
      tip.style.top = `${box.bottom + 6}px`;
    }, 400);
  });
  root.addEventListener("mouseout", (e) => {
    if (linkHrefFrom(e.target)) hide();
  });
  root.addEventListener("keydown", hide);
  root.addEventListener("scroll", hide, true);
}

// ---- Editor zoom -----------------------------------------------------------

/**
 * Apply the current zoom to the writing surface.
 *
 * One CSS variable on the root, consumed by `.editor .milkdown` — everything
 * inside it is sized in `em`, so headings, code and the measure all follow from
 * this single number. Nothing about the document changes: zoom is presentation
 * only, so §3.2 is untouched.
 */
function applyZoom(): void {
  document.documentElement.style.setProperty("--editor-zoom", String(editorZoom));
}

function setZoom(next: number): void {
  if (next === editorZoom) return;
  editorZoom = next;
  applyZoom();
  setStatus(`缩放 ${formatZoom(editorZoom)}`);
  scheduleSessionSave();
}

// ---- Export ----------------------------------------------------------------

async function doExportThemePdf(): Promise<void> {
  const tab = tabs.active();
  if (!tab || tab.format !== "markdown" || !desk.supportsThemePdf() || exporting) return;
  exporting = true;
  try {
    setStatus("正在排版 PDF");
    const title = tab.name.replace(/\.(md|markdown)$/i, "") || "未命名";
    if (!sourceMode) flushMath(editor);
    const source = sourceMode?.read();
    const html = source === undefined ? docToHtml(editor)
      : editor.action((ctx) => serializeDocHtml(ctx.get(parserCtx)(splitFrontMatter(source).body)));
    const theme = academicTheme(activeThemeName)?.variant;
    const margins = theme ? academicPdfMargins(preferences) : null;
    const { buildPrintHtml } = await import("./export/academic-print");
    const printHtml = await buildPrintHtml(html, {
      title,
      theme,
      margins: margins ?? undefined,
      themeCss: activeThemeCss,
      docPath: tab.path,
      resolveImage: desk.resolveImage,
    });
    const path = await desk.exportThemePdf(printHtml, `${title}.pdf`, tab.path, margins);
    if (path) showMessage("导出完成", path, path);
    setStatus(path ? `已导出 ${basename(path)}` : "");
  } catch (error) {
    reportError(error);
  } finally {
    exporting = false;
  }
}

/**
 * Export the active document to a standalone HTML file. The pipeline keeps the
 * one sanitization path (§3.3): comrak renders in Rust → the untrusted HTML is
 * sanitized here via `sanitizeHtml` → wrapped in a self-contained document →
 * written atomically in Rust. Disk access never leaves the backend (§10).
 */
async function doExportHtml(): Promise<void> {
  const tab = tabs.active();
  if (!tab) return;
  try {
    // Deliberately the editor's markdown, not `serializeEditor` — that would
    // rejoin the front matter, and an export wants the rendered document. This
    // used to rely on comrak stripping the block (`opens_with_front_matter` in
    // `mdhtml`); now the block never reaches it, and that guard is the parity
    // partner of the splitter rather than the mechanism (§7).
    const markdown = markdownForExport(false);
    const dirty = await markdownToHtml(markdown); // untrusted comrak output
    const safe = sanitizeHtml(dirty); // §3.3 chokepoint — before it hits a file
    const title = tab.name.replace(/\.(md|markdown)$/i, "");
    const dark = theme?.resolved() === "dark";
    let content = safe;
    if (/language-mermaid/i.test(safe)) {
      const template = document.createElement("template");
      template.innerHTML = safe;
      await renderExportDiagrams(template.content, dark);
      content = template.innerHTML;
    }
    const html = buildStandaloneHtml(content, { title, dark });
    const suggested = `${title || "untitled"}.html`;
    const path = await exportHtml(html, suggested);
    if (path) setStatus(`已导出 ${basename(path)}`);
  } catch (e) {
    setStatus(`导出失败：${String(e)}`);
  }
}

/**
 * Export the active document to RTF. The whole pipeline is in Rust (`mdrtf`
 * renders, the command writes) — RTF is inert, so there is no sanitization step
 * like HTML export needs (§7).
 */
async function doExportRtf(): Promise<void> {
  const tab = tabs.active();
  if (!tab) return;
  try {
    // Body only, like HTML export above: the block is no longer in the editor.
    const markdown = markdownForExport(false);
    const title = tab.name.replace(/\.(md|markdown)$/i, "");
    const path = await exportRtf(markdown, `${title || "untitled"}.rtf`);
    if (path) setStatus(`已导出 ${basename(path)}`);
  } catch (e) {
    setStatus(`导出失败：${String(e)}`);
  }
}

// ---- Clipboard image paste -------------------------------------------------

/**
 * Persist a pasted image beside the active document and return the relative
 * `src` for the editor to link (§6). Requires the document to be saved — the
 * relative `assets/…` path only makes sense once it has a location on disk.
 */
const imageBridge = deskImages({
  document: () => ({ path: tabs.active()?.path ?? null, epoch: documentEpoch }),
  saveBytes: (bytes, path) => saveClipboardImage(Array.from(bytes), path),
  resolve: desk.resolveImage,
  upload: (path, src) => preferences.imageMode === "picgo" ? desk.uploadImage(path, src, preferences.picgoPath) : null,
  report: setStatus,
});

// ---- External changes ------------------------------------------------------

function scheduleSidebarRefresh(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    if (!workspaceRoot) return;
    openFolder(workspaceRoot)
      .then((tree) => {
        workspaceFiles = tree;
        sidebar.setRoot(basename(workspaceRoot!), tree, workspaceRoot);
        sidebar.setActivePath(tabs.active()?.path ?? null);
      })
      .catch(() => {});
  }, 300);
}

/**
 * The file behind an open tab has vanished. A sync daemon deleting a file the
 * user has open must not vaporize their buffer: keep it, mark it dirty, and the
 * next save recreates the file.
 *
 * An `error` divergence is cleared here because the deletion is what that read
 * tripped over, and an `error` has no user-actionable exit — leaving it set
 * would block the very save this status line promises. A `conflict` divergence
 * is left alone: its `theirs` is real content the user can still park.
 */
function markRemovedOnDisk(tab: TabState): void {
  const alreadyKnown = tab.removedOnDisk;
  const wasDirty = tab.dirty;
  if (tab.diverged?.reason === "error") tabs.setDiverged(tab.id, null);
  // Dirty so the close guard warns and the journal picks the buffer up;
  // `removedOnDisk` so the bulk writers leave the recreation to the user (see the
  // field's doc comment and `selectSavable`).
  tabs.setRemovedOnDisk(tab.id, true);
  tabs.setDirty(tab.id, true);
  // `setDirty` only re-renders the tab strip — the recovery journal is written
  // exclusively by the autosave debounce, so without this arming step the buffer
  // of a note whose file just vanished lives nowhere but memory: the file is
  // gone, the journal has no entry, and if Toril never saved this note version
  // history has nothing either. Kill the process and the only copy is lost (§3).
  //
  // Armed on the transition only. Every save and every autosave tick reconciles,
  // so arming unconditionally would re-arm the debounce from inside its own
  // flush and cycle a journal write plus a `merge_external` round-trip every two
  // seconds for as long as the file stays deleted.
  if (!alreadyKnown || !wasDirty) autosave?.notifyChange();
  // Announce the transition only, for the same reason.
  if (!alreadyKnown) setStatus(`${tab.name} 已从磁盘移除，可保存以重新创建`);
}

/**
 * Reconcile one tab against disk and act on the result.
 *
 * Called from the watcher and (Task 11) from the pre-save check. The watcher is
 * an optimization; the save path is the guarantee — watchers drop and coalesce
 * events on network shares and some sync clients.
 *
 * This replaces the old 2-second `isSelfWrite` window. After Toril saves, disk
 * equals `base`, so a self-triggered event reports `unchanged` and stops here —
 * a byte comparison where a timer used to guess.
 */
async function reconcile(tab: TabState): Promise<void> {
  if (!tab.path) return;
  const path = tab.path;

  /** The live editor for the active tab; `null` means "this tab isn't on screen". */
  const liveBuffer = (): string | null =>
    tab.id === tabs.active()?.id ? serializeEditor(tab.format) : null;

  // The file may be deleted while we await IPC below; the `remove` branch of the
  // watcher owns that tab from then on, and applying a stale merge over the top
  // of its decision would undo it.
  const epoch = removalEpoch.get(path) ?? 0;
  const removedMeanwhile = (): boolean => (removalEpoch.get(path) ?? 0) !== epoch;

  // Up to two attempts, because `mine` is captured *before* an await and the two
  // outcomes that end in `loadIntoEditor` replace the ProseMirror document
  // wholesale. Anything typed while `merge_external` was in flight is on screen
  // but not in `mine`, so it is not in the merged text either — applying it
  // destroys those keystrokes, and the `reload` branch also clears `dirty`, so
  // the loss isn't even flagged. Detect it by re-selecting `mine` after the
  // await and comparing; recompute once against the buffer that actually exists.
  //
  // A second race falls through to a conflict rather than bailing out. Bailing
  // would leave the tab un-diverged with an external change unaccounted for, and
  // this function is also the pre-write check (`recheckBeforeWrite`,
  // `reconcileWritableTabs`) — a silent "no result" there reads as "clear to
  // write" and the save clobbers the external change. Failing closed keeps both
  // sides: the banner parks the loser whichever way the user answers.
  for (let attempt = 0; attempt < 2; attempt++) {
    await pendingWrites.get(path)?.catch(() => {});
    if (tabs.byPath(path) !== tab) return;
    const mine = selectMine(tab, liveBuffer);
    const base = tab.base;

    let report: MergeReport;
    try {
      report = await mergeExternal(path, base, mine);
    } catch {
      // One retry: a sync client may hold the file open for a moment mid-write.
      await new Promise((r) => setTimeout(r, 200));
      try {
        report = await mergeExternal(path, base, mine);
      } catch (e) {
        if (tabs.byPath(path) !== tab) return;
        // Fail closed — block writes rather than risk overwriting something we
        // could not read (§3).
        tabs.setDiverged(tab.id, {
          theirs: "",
          reason: "error",
          message:
            `无法读取磁盘文件（${String(e)}）。` +
            `编辑内容已保留，恢复读取后可以保存`,
        });
        renderConflictBar();
        return;
      }
    }
    if (tabs.byPath(path) !== tab) return;
    if (removedMeanwhile()) {
      tabs.setDiverged(tab.id, {
        theirs: "",
        reason: "error",
        message: "文件正在更新，请稍后再次保存",
      });
      renderConflictBar();
      queueExternalReconcile(path);
      return;
    }
    if (tab.base !== base || pendingWrites.has(path)) {
      if (attempt === 0) continue;
      tabs.setDiverged(tab.id, {
        theirs: "",
        reason: "error",
        message: "文件正在更新，请稍后再次保存",
      });
      renderConflictBar();
      queueExternalReconcile(path);
      return;
    }

    // The file is gone. That is not a conflict and not an error: there is no
    // "theirs" to weigh against, the buffer is the only copy left, and the answer
    // is to recreate the file on the next save. Handled here rather than in
    // `decideAction` because it is the one outcome that must *unblock* a write —
    // and it does not depend on `mine`, so a raced buffer cannot make it wrong.
    if (report.outcome === "missing") {
      markRemovedOnDisk(tab);
      updateTitle();
      renderConflictBar();
      return;
    }
    // The read succeeded, so the file exists — a previous removal has been undone
    // (restored by the sync client, or recreated by a save). Clear the flag here
    // rather than only on our own writes, so an externally restored file starts
    // autosaving again without the user having to do anything.
    tabs.setRemovedOnDisk(tab.id, false);

    // Only the two buffer-replacing outcomes are gated. `unchanged` means disk
    // equals base — a fact about disk alone — and `conflict` writes nothing and
    // blocks the tab, which is the safe direction to be wrong in.
    if (report.outcome === "theirsOnly" || report.outcome === "merged") {
      if (selectMine(tab, liveBuffer) !== mine) {
        if (attempt === 0) continue;
        report = { outcome: "conflict", content: null, theirs: report.theirs };
      }
    }

    const action = decideAction(report, tab.format, tab.dirty);
    switch (action.kind) {
      case "none":
        // If an external writer reverted their change, the conflict resolves
        // itself and the banner goes away.
        if (tab.diverged) {
          tabs.setDiverged(tab.id, null);
          renderConflictBar();
        }
        return;

      case "reload":
        tab.content = action.theirs;
        tabs.setBase(tab.id, action.theirs);
        tabs.setDiverged(tab.id, null);
        tabs.setDirty(tab.id, false);
        if (tab.id === tabs.active()?.id) {
          refreshEditorFromDisk(action.theirs, tab.format);
          if (panes.railVisible && panes.railTab === "outline") outline?.refresh();
          statusBar?.refresh();
        }
        updateTitle();
        renderConflictBar();
        setStatus(`已重新加载 ${tab.name}`);
        return;

      case "applyMerge":
        tab.content = action.merged;
        // base becomes THEIRS, not the merged text: theirs is what is on disk now.
        tabs.setBase(tab.id, action.theirs);
        tabs.setDiverged(tab.id, null);
        tabs.setDirty(tab.id, !action.clean);
        if (tab.id === tabs.active()?.id) {
          loadIntoEditor(action.merged, tab.format);
          outline?.refresh();
          statusBar?.refresh();
        }
        updateTitle();
        renderConflictBar();
        // The merged text exists nowhere but memory until the user saves, so put
        // it in the recovery journal now (§3) — `setDirty` alone never does.
        autosave?.notifyChange();
        setStatus(
          action.clean
            ? `${tab.name}: 磁盘改动与你的编辑一致`
            : `已合并 ${tab.name} 的磁盘改动，请复核后保存`,
        );
        return;

      case "conflict":
        tabs.setDiverged(tab.id, {
          theirs: action.theirs,
          reason: "conflict",
          message: action.message,
        });
        renderConflictBar();
        // Replace whatever the status line said last — it was often an earlier
        // "Merged external changes…", contradicting the banner beside it.
        setStatus(`${tab.name} 已在磁盘中修改，请选择要保留的版本`);
        return;
    }
  }
}

/** Show the banner for the active tab if it is diverged; hide it otherwise. */
function renderConflictBar(): void {
  const tab = tabs.active();
  if (!tab || !tab.diverged) {
    conflictBar?.hide();
    return;
  }
  // An `error` divergence has no `theirs`, so neither choice exists and nothing
  // has been parked — the bar renders as a notice, without the two buttons or
  // the park guarantee that `resolveConflict` would refuse to honour.
  if (tab.diverged.reason === "error") {
    conflictBar?.show({ name: tab.name, message: tab.diverged.message, actions: "none" });
    return;
  }
  conflictBar?.show({
    name: tab.name,
    message: tab.diverged.message,
    actions: "resolve",
    onKeepMine: () => void resolveConflict(tab, true),
    onUseTheirs: () => void resolveConflict(tab, false),
  });
}

/**
 * Resolve a conflict by parking the losing side, in both directions.
 *
 * The park happens FIRST. If it fails the whole resolution aborts — no reload,
 * `diverged` stays set, the banner stays up. If we cannot preserve the losing
 * side, we do not get to destroy it (§3). This is the most important error path
 * in the feature.
 */
async function resolveConflict(tab: TabState, keepMine: boolean): Promise<void> {
  if (!tab.path || !tab.diverged) return;
  // An `error` divergence has no `theirs` — we never managed to read the file.
  // Acting on it would park an empty conflict copy and, for "Use theirs", blank
  // the buffer. Refuse: the state clears itself as soon as the file reads again.
  if (tab.diverged.reason === "error") {
    setStatus(`${tab.name} 仍无法从磁盘读取，当前编辑内容已保留`);
    return;
  }
  const theirs = tab.diverged.theirs;
  // Same rule as `reconcile`: "my version" of a tab with no unsaved edits is the
  // merge base, not a fresh canonical serialization of the buffer (`selectMine`).
  const mine = selectMine(tab, () =>
    tab.id === tabs.active()?.id ? serializeEditor(tab.format) : null,
  );

  let parked: string;
  try {
    parked = await writeConflictCopy(tab.path, keepMine ? theirs : mine);
  } catch (e) {
    setStatus(`保存冲突副本失败，当前编辑内容已保留 (${String(e)})`);
    return; // diverged stays set; the banner stays up
  }

  if (keepMine) {
    tabs.setBase(tab.id, theirs); // disk holds theirs; the buffer is still ours
    tabs.setDiverged(tab.id, null);
    tabs.setDirty(tab.id, true);
  } else {
    tab.content = theirs;
    tabs.setBase(tab.id, theirs);
    tabs.setDiverged(tab.id, null);
    tabs.setDirty(tab.id, false);
    if (tab.id === tabs.active()?.id) {
      loadIntoEditor(theirs, tab.format);
      outline?.refresh();
      statusBar?.refresh();
    }
  }
  updateTitle();
  renderConflictBar();
  // Keep-mine leaves the buffer dirty and unwritten, and keep-theirs drops an
  // entry the journal still holds; `setDirty` re-renders the tab strip and
  // nothing else, so the journal only moves when the autosave debounce is armed.
  autosave?.notifyChange();
  if (workspaceRoot) scheduleSidebarRefresh(); // the conflict copy is a new file
  setStatus(`另一版本已保存为 ${basename(parked)}`);
}

function handleWorkspaceChange(change: WorkspaceChange): void {
  // The tree may have changed (create/remove/rename) — refresh the sidebar.
  if (change.kind !== "modify" || change.paths.length > 1) scheduleSidebarRefresh();

  if (change.kind === "remove") {
    // Atomic replacements can briefly remove the old path before creating it again.
    // Invalidate in-flight reads, then check disk after the event burst settles.
    for (const tab of tabs.list()) {
      if (!tab.path || !change.paths.some((path) => isAtOrUnder(tab.path!, path))) continue;
      removalEpoch.set(tab.path, (removalEpoch.get(tab.path) ?? 0) + 1);
      queueExternalReconcile(tab.path);
    }
    return;
  }
  if (change.kind !== "modify" && change.kind !== "create") return;

  // Coalesce bursts without postponing refresh indefinitely during continuous writes.
  for (const tab of tabs.list()) {
    if (!tab.path || !change.paths.some((changed) => isAtOrUnder(tab.path!, changed) && isAtOrUnder(changed, tab.path!))) continue;
    const path = tab.path;
    queueExternalReconcile(path);
  }
}

// ---- Session memory: remember last folder + open files ---------------------

/**
 * Snapshot the session (workspace folder + file-backed tabs + the active one)
 * to disk. Debounced and best-effort — failures are swallowed so persistence
 * never interferes with editing. Only paths are stored, never buffer contents,
 * so the file on disk remains the single source of truth (§3.2).
 */
function scheduleSessionSave(): void {
  if (restoringSession) return;
  if (sessionTimer) clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => void saveCurrentSession().catch(() => {}), 400);
}

function saveCurrentSession(): Promise<void> {
  if (sessionTimer) clearTimeout(sessionTimer);
  sessionTimer = null;
  if (restoringSession) return Promise.resolve();
  const settings: Settings = {
    version: 1,
    last_folder: rememberedWorkspace,
    open_files: tabs.list().map((t) => t.path).filter((p): p is string => p !== null),
    active_file: tabs.active()?.path ?? null,
    theme: theme?.current() ?? null,
    ...toSettingsPatch(panes),
    outline_visible: null,
    history_visible: null,
    autosave: autosaveEnabled,
    autosave_debounce_ms: autosaveDebounceMs,
    editor_zoom: editorZoom,
    recent_files: recentFiles,
  };
  return saveSettings(settings);
}

async function restoreSettings(settings: Settings | null, restoreWorkspace: boolean): Promise<Settings | null> {
  if (!settings) return null;

  // `version` is 0 only for a settings file that has never been written, since
  // every save stamps the current version — so this is "Toril has never run
  // here", not "nothing to restore".
  firstRun = settings.version === 0;

  // Theme first, so the restored UI paints in the right palette.
  if (theme && !localStorage.getItem(preferencesKey) && isTheme(settings.theme)) {
    preferences.appearance = settings.theme;
    theme.applyInitial(settings.theme);
  }
  // Widths are clamped against the *current* viewport, so a layout saved on a
  // larger monitor cannot restore into something unusable here. Applied without
  // persisting: restoring is not a user edit, and writing back immediately would
  // make a clamp permanent for the wider screen too.
  if (!firstRun) {
    const restored = restorePaneState(settings, window.innerWidth);
    setPanes({ ...restored, sidebarWidth: restored.railVisible ? restored.railWidth : restored.sidebarWidth, sidebarVisible: restored.sidebarVisible && !restored.railVisible }, false);
  }
  if (!localStorage.getItem(preferencesKey)) {
    if (settings.autosave !== null) autosaveEnabled = preferences.autosave = settings.autosave;
    if (settings.autosave_debounce_ms !== null) {
      autosaveDebounceMs = settings.autosave_debounce_ms;
      preferences.autosaveDelay = autosaveDebounceMs / 1000;
    }
  }
  autosave?.setConfig({ enabled: autosaveEnabled, debounceMs: autosaveDebounceMs });

  syncMenuChecks();

  // Normalized rather than trusted: session.json is a file a user can edit, and
  // a stored zoom of 0 would render the editor unreadable with no way to zoom
  // back out (`zoom.ts`).
  editorZoom = normalizeZoom(settings.editor_zoom);
  applyZoom();

  // Untrusted shape, not just untrusted values: a hand-edited or crash-truncated
  // session.json must not throw here, where an exception costs the user the
  // whole restored session.
  recentFiles = readSharedRecent(normalizeRecent(settings.recent_files));
  syncRecentMenu();
  if (preferences.startup === "blank") return settings;

  rememberedWorkspace = settings.last_folder;
  if (restoreWorkspace && rememberedWorkspace) {
    try {
      await loadWorkspace(rememberedWorkspace);
    } catch {
      // folder gone/moved — skip, leave workspaceRoot unset
    }
  }

  return settings;
}

async function restoreDocuments(settings: Settings | null, launchPath: string | null): Promise<void> {
  if (launchPath) {
    await openPathOrReport(launchPath, true);
    return;
  }
  const files = settings?.open_files ?? [];
  const preferred = settings?.active_file ?? null;
  if (independentDocuments() && preferred) await openPath(preferred).catch(() => {});
  for (const path of files) {
    if (!independentDocuments() || path !== preferred) await openPath(path).catch(() => {});
  }
  if (settings && isPrimaryWindow) {
    const previous = await desk.previousDocumentWindows().catch(() => []);
    for (const path of previous) {
      try {
        await openPath(path, true);
        await desk.acknowledgeDocumentWindow(path);
      } catch {
        // The registry retains a path that may become readable later.
      }
    }
  }
  if (!independentDocuments() && preferred) await openPath(preferred).catch(() => {});
}

function recoveredCopy(entry: RecoveryEntry): RecoveryEntry {
  return { ...entry, path: null, name: `${entry.name}（恢复副本）` };
}

async function restoreBuffer(entry: RecoveryEntry): Promise<void> {
  if (independentDocuments() && !canReuseWindow()) {
    // The child writes the recovery journal before showing the editor.
    const exists = entry.path ? await openFile(entry.path).then(() => true, () => false) : false;
    if (entry.path && !exists) {
      await desk.openDocumentWindow(undefined, entry);
    } else {
      try {
        await desk.openDocumentWindow(entry.path ?? undefined, entry);
      } catch (error) {
        // A separately recovered journal may contain a second version of the same note.
        if (!entry.path || !String(error).includes("已有窗口打开该文件")) throw error;
        await desk.openDocumentWindow(undefined, recoveredCopy(entry));
      }
    }
    return;
  }

  let draft = entry;
  if (entry.path) {
    const claim = await desk.claimDocumentWindow(entry.path).catch(() => null);
    const path = claim?.existingPath ?? entry.path;
    if (!claim?.claimed || tabs.byPath(path)) draft = recoveredCopy(entry);
    else draft = { ...entry, path };
  }

  try {
    const tab = tabs.open(draft);
    tabs.setDirty(tab.id, true);
    recoveredTabs.add(tab);
    const disk = draft.path ? await openFile(draft.path).catch(() => null) : null;
    tabs.setBase(tab.id, disk?.content ?? "");
    tabs.setRemovedOnDisk(tab.id, Boolean(draft.path && !disk));
    if (draft.path) await watchDocumentFolder(draft.path);
    updateTitle();
    renderConflictBar();
  } catch (error) {
    const list = tabs.list();
    const failed = draft.path ? tabs.byPath(draft.path) : list[list.length - 1];
    if (failed && !failed.dirty) tabs.close(failed.id);
    if (draft.path) await desk.releaseDocumentPath(draft.path).catch(() => {});
    throw error;
  }
}

function recoverySnapshot(): RecoveryEntry[] {
  captureActiveBuffer();
  return [...snapshotDirty(tabs.list()), ...unappliedRecovery];
}

async function recoverCrashedBuffers(): Promise<void> {
  const entries = await loadRecovery().catch(() => []);
  for (const entry of entries) {
    try { await restoreBuffer(entry); }
    catch { unappliedRecovery.push(entry); }
  }
  if (entries.length) await saveRecovery(recoverySnapshot());

  if (isPrimaryWindow) {
    const orphans = await desk.listOrphanRecoveries().catch(() => []);
    for (const { label, entries } of orphans) {
      for (const entry of entries) {
        try { await restoreBuffer(entry); }
        catch { unappliedRecovery.push(entry); }
      }
      await saveRecovery(recoverySnapshot());
      await desk.clearOrphanRecovery(label).catch(() => {});
    }
  }
  if (tabs.list().some((tab) => recoveredTabs.has(tab))) setStatus("已恢复未保存的文档");
}

// ---- Wiring ----------------------------------------------------------------

function documentBlockLines(content: string, format: DocFormat): number[] {
  if (format !== "markdown") return [];
  const body = splitFrontMatter(content).body;
  const prefixLines = content.slice(0, content.length - body.length).split("\n").length - 1;
  return editor.action((ctx) => {
    const tree = ctx.get(remarkCtx).parse(body);
    return tree.children.filter((child) => child.type !== "definition")
      .map((child) => (child.position?.start.line ?? 1) + prefixLines);
  });
}

function topRichBlock(): number {
  const root = document.querySelector("#write");
  const scroller = editorScroller();
  if (!root || !scroller) return 0;
  const top = scroller.getBoundingClientRect().top + 3;
  return Math.max(0, [...root.children].findIndex((block) => block.getBoundingClientRect().bottom > top));
}

function revealRichBlock(index: number, scroller: HTMLElement): void {
  const root = document.querySelector("#write");
  if (!root?.children.length) return;
  const block = root.children[Math.min(index, root.children.length - 1)];
  scroller.scrollTop += block.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 4;
}

async function toggleSource(): Promise<void> {
  if (switchingSource) return;
  closeTableDialog();
  const host = document.querySelector<HTMLElement>("#source-editor");
  const button = document.querySelector<HTMLElement>("#btn-source");
  if (!host) return;
  switchingSource = true;
  const scroller = editorScroller();
  const scrollFraction = scroller ? scroller.scrollTop / Math.max(1, scroller.scrollHeight - scroller.clientHeight) : 0;
  let targetBlock: number | null = null;
  let targetLine: number | null = null;
  try {
    if (sourceMode) {
      const previous = sourceMode;
      const format = tabs.active()?.format ?? "markdown";
      const content = previous.read();
      const starts = documentBlockLines(content, format);
      const line = previous.topLine();
      if (starts.length) {
        targetBlock = 0;
        for (const [index, start] of starts.entries()) {
          if (start > line) break;
          targetBlock = index;
        }
      }
      sourceMode = null;
      try {
        loadIntoEditor(content, format);
      } catch (error) {
        sourceMode = previous;
        throw error;
      }
      previous.destroy();
    } else {
      const { SourceMode } = await import("./editor/source-mode");
      const tab = tabs.active();
      if (!tab) return;
      flushMath(editor, { close: true });
      const content = serializeEditor(tab.format);
      const starts = documentBlockLines(content, tab.format);
      if (starts.length) targetLine = starts[Math.min(topRichBlock(), starts.length - 1)];
      sourceMode = new SourceMode(host, onEditorChange, () => preferences);
      sourceMode.load(content, tab.format === "markdown");
      applyEditorPreferences();
      documentEpoch++;
      searchBar?.close();
    }
    const enabled = sourceMode !== null;
    host.hidden = !enabled;
    button?.setAttribute("aria-pressed", String(enabled));
    document.body.classList.toggle("desk-source", enabled);
    syncMenuChecks();
    statusBar?.refresh();
    if (panes.railVisible && panes.railTab === "outline") outline?.refresh();
    if (sourceMode) sourceMode.focus();
    else editor.action((ctx) => ctx.get(editorViewCtx).focus());
    const targetMode = sourceMode;
    const epoch = documentEpoch;
    requestAnimationFrame(() => {
      if (!scroller || epoch !== documentEpoch || sourceMode !== targetMode) return;
      if (targetMode && targetLine !== null) targetMode.revealLine(targetLine);
      else if (targetBlock !== null) revealRichBlock(targetBlock, scroller);
      else scroller.scrollTop = scrollFraction * Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    });
  } catch (error) {
    reportError(error);
  } finally {
    switchingSource = false;
  }
}

function toggleWritingMode(mode: "focus" | "typewriter"): void {
  const enabled = document.body.classList.toggle(`desk-${mode}`);
  syncMenuChecks();
  if (sourceMode) sourceMode.focus();
  else editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    view.focus();
    view.dispatch(view.state.tr);
  });
  setStatus(`${mode === "focus" ? "专注模式" : "打字机模式"}已${enabled ? "开启" : "关闭"}`);
}

function editHistory(redoing: boolean): void {
  if (sourceMode) { sourceMode.undo(redoing); return; }
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    if (view.composing) return;
    view.focus();
    (redoing ? redo : undo)(view.state, view.dispatch);
  });
}

function markdownForExport(includeFrontMatter: boolean): string {
  if (!sourceMode) flushMath(editor);
  if (liveFormat === "html") {
    if (sourceMode) reparseSource();
    return docToMarkdown(editor);
  }
  const content = serializeEditor("markdown");
  return includeFrontMatter ? content : splitFrontMatter(content).body;
}

function reparseSource(): void {
  if (!sourceMode) return;
  const previous = loading;
  loading = true;
  try {
    if (liveFormat === "html") htmlToDoc(editor, sourceMode.read());
    else markdownToDoc(editor, splitFrontMatter(sourceMode.read()).body);
  } finally {
    loading = previous;
  }
}

async function viewReference(path: string, line: number | null): Promise<void> {
  const tab = tabs.active();
  if (await openLocalReference(path, line)) return;
  const { content } = await openFile(path);
  if (tabs.active() !== tab || document.querySelector("dialog[open]")) return;
  const lines = content.split(/\r\n?|\n/);
  const target = Math.min(line ?? 1, lines.length);
  const first = Math.max(1, target - 10);
  const last = Math.min(lines.length, target + 10);
  const title = line && line > lines.length ? `仅有 ${lines.length} 行` : `第 ${target} 行`;
  const code = document.createElement("code");
  const highlight = document.createElement("mark");
  for (let n = first; n <= last; n++) {
    const text = String(n).padStart(String(last).length) + "  " + lines[n - 1] + "\n";
    if (n === target) {
      highlight.textContent = text;
      code.append(highlight);
    } else code.append(text);
  }
  showMessage(`${basename(path)} · ${title}（只读）`, code);
  requestAnimationFrame(() => highlight.scrollIntoView({ block: "center" }));
}

function showMessage(title: string, body: string | HTMLElement, path?: string): void {
  const dialog = document.querySelector<HTMLDialogElement>("#desk-message")!;
  document.querySelector("#desk-message-title")!.textContent = title;
  document.querySelector("#desk-message-body")!.replaceChildren(body);
  for (const [id, reveal] of [["#desk-export-file", false], ["#desk-export-folder", true]] as const) {
    const button = document.querySelector<HTMLButtonElement>(id)!;
    button.hidden = !path;
    button.onclick = path ? () => void desk.openOutput(path, reveal).catch(reportError) : null;
  }
  showDeskDialog(dialog);
}

function reportError(error: unknown): void {
  showMessage("操作失败", String(error));
}

const pandocExtensions = { "pdf-typst": "pdf", "pdf-xelatex": "pdf", "latex-source": "tex", "docx-standard": "docx" };
let exporting = false;
async function runPandoc(profile: string): Promise<void> {
  const tab = tabs.active();
  const extension = pandocExtensions[profile as keyof typeof pandocExtensions];
  if (!tab || !extension || exporting) return;
  exporting = true;
  try {
    const stem = tab.name.replace(/\.(?:md|markdown|html?)$/i, "") || "未命名";
    setStatus("正在准备 Pandoc 导出");
    const content = markdownForExport(true);
    const split = splitFrontMatter(content);
    if (split.body.includes("\\(") || split.body.includes("\\[")) {
      split.body = editor.action((ctx) => bracketMathForPandoc(split.body, ctx.get(remarkCtx).parse(split.body)));
    }
    const path = await desk.exportPandoc(joinFrontMatter(split), tab.path, profile, `${stem}.${extension}`, preferences.pandocPath, preferences.typstPath, preferences.xelatexPath);
    if (path) showMessage("导出完成", path, path);
    setStatus(path ? `已导出 ${basename(path)}` : "");
  } catch (error) {
    setStatus("导出失败");
    showMessage("Pandoc 导出失败", String(error));
  } finally {
    exporting = false;
  }
}

async function exportEnvironment(values: DeskPreferences): Promise<string> {
  const tools = await desk.pandocEnvironment(values.pandocPath, values.typstPath, values.xelatexPath);
  return `Pandoc  ${tools.pandoc}\nTypst  ${tools.typst}\nXeLaTeX  ${tools.xelatex}`;
}

async function checkPandoc(): Promise<void> {
  try { showMessage("Pandoc 环境", await exportEnvironment(preferences)); }
  catch (error) { reportError(error); }
}

function showPreferences(category?: PreferencesCategory): void {
  closeTableDialog();
  appMenu?.dismiss();
  searchBar?.close();
  preferencesPage?.open(preferences, category);
}

let interfaceFontName: string | undefined;
let localInterfaceFont: FontFace | undefined;

async function applyInterfaceFont(font: string): Promise<void> {
  if (font === interfaceFontName) return;
  interfaceFontName = font;
  const style = document.documentElement.style;
  if (localInterfaceFont) {
    document.fonts.delete(localInterfaceFont);
    localInterfaceFont = undefined;
  }
  if (font) style.setProperty("--app-ui-font-prefix", cssFontFamily(font) + ",");
  else style.removeProperty("--app-ui-font-prefix");
  if (!font || !desk.supportsDocumentWindows()) return;
  const url = await desk.interfaceFont(font);
  if (!url || interfaceFontName !== font) return;
  const face = await new FontFace("Inklite Local UI", "url(" + JSON.stringify(url) + ")").load();
  if (interfaceFontName !== font) return;
  document.fonts.add(face);
  localInterfaceFont = face;
  style.setProperty("--app-ui-font-prefix", '"Inklite Local UI",' + cssFontFamily(font) + ",");
}

function applyEditorPreferences(): void {
  const root = document.documentElement;
  void applyInterfaceFont(preferences.fontFamily.trim()).catch(console.warn);
  document.documentElement.style.setProperty("--desk-font-size", `${preferences.fontSize}px`);
  document.documentElement.style.setProperty("--desk-paper-width", `${preferences.editorWidth}px`);
  root.style.setProperty("--desk-wallpaper-opacity", preferences.wallpaperOpacity + "%");
  root.style.setProperty("--desk-wallpaper-fit", preferences.wallpaperFit);
  const zoom = preferences.wallpaperScale / 100;
  const scale = preferences.wallpaperFit === "cover" ? Math.max(1, zoom) : zoom;
  root.style.setProperty("--desk-wallpaper-transform", scale === 1 ? "none" : `scale(${scale})`);
  root.toggleAttribute("data-background-image", Boolean(windowBackground) && preferences.wallpaperOpacity > 0);
  sourceMode?.configure({
    lineNumbers: preferences.sourceLineNumbers,
    copyMode: preferences.sourceCopyMode,
  });
  if (editor) setSoftBreaks(editor, liveFormat === "markdown" && preferences.preserveSoftBreaks);
}

async function insertSourceImage(save: (path: string) => Promise<string>): Promise<void> {
  const source = sourceMode;
  const epoch = documentEpoch;
  const path = tabs.active()?.path;
  if (!source) return;
  if (!path) { setStatus("请先保存文档，再插入图片"); return; }
  try {
    const local = await save(path);
    if (source !== sourceMode || epoch !== documentEpoch) return;
    const upload = preferences.imageMode === "picgo" ? () => desk.uploadImage(path, local, preferences.picgoPath) : undefined;
    await source.insertImage(local, upload);
  } catch (error) {
    setStatus(`图片处理失败：${String(error)}`);
  }
}

const backgroundRevisionKey = "inklite-background-revision";
let backgroundRequest = 0;
let backgroundReady = false;
let windowBackground: HTMLImageElement | HTMLCanvasElement | null = null;
let windowBackgroundUrl: string | null = null;
let backgroundLoad = Promise.resolve();

function windowBackgroundScheme(): ColorScheme {
  return document.documentElement.dataset.windowTheme === "dark" ? "dark" : "light";
}

function renderWindowBackground(image: HTMLImageElement | HTMLCanvasElement | null, url: string | null): void {
  windowBackgroundUrl = url;
  windowBackground?.remove();
  windowBackground = image;
  if (image) document.body.prepend(image);
  document.documentElement.toggleAttribute("data-background-image", Boolean(image) && preferences.wallpaperOpacity > 0);
}

function refreshWindowBackground(): Promise<void> {
  backgroundLoad = loadWindowBackground();
  return backgroundLoad;
}

async function loadWindowBackground(): Promise<void> {
  const scheme = windowBackgroundScheme();
  const request = ++backgroundRequest;
  try {
    const asset = await desk.loadBackgroundImage(scheme);
    const url = asset?.url ?? null;
    if (request !== backgroundRequest || scheme !== windowBackgroundScheme() || url === windowBackgroundUrl) return;
    let wallpaper: HTMLImageElement | HTMLCanvasElement | null = null;
    if (url) {
      const image = new Image();
      image.alt = "";
      image.decoding = "async";
      image.src = url;
      wallpaper = image;
      if (preferences.wallpaperOpacity > 0) {
        await image.decode();
        if (request !== backgroundRequest) return;
        const limit = Math.max(2560, Math.min(3840, Math.ceil(Math.max(screen.width, screen.height) * devicePixelRatio)));
        const scale = limit / Math.max(image.naturalWidth, image.naturalHeight);
        if (asset?.downsample && scale < 1) {
          // Upload a screen-sized raster instead of a full-resolution photo.
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
          const context = canvas.getContext("2d", { willReadFrequently: true });
          if (context) {
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            canvas.setAttribute("aria-hidden", "true");
            wallpaper = canvas;
          }
        }
      }
      wallpaper.id = "window-wallpaper";
    }
    if (request === backgroundRequest && scheme === windowBackgroundScheme()) renderWindowBackground(wallpaper, url);
  } catch (error) {
    if (request === backgroundRequest) throw error;
  }
}

async function updateWindowBackground(scheme: ColorScheme): Promise<void> {
  localStorage.setItem(backgroundRevisionKey, scheme + ":" + Date.now() + ":" + Math.random());
  if (scheme === windowBackgroundScheme()) await refreshWindowBackground();
}

function installPreferences(): void {
  const workspace = document.querySelector<HTMLElement>("#workspace")!;
  const status = document.querySelector<HTMLElement>("#statusbar")!;
  const menu = document.querySelector<HTMLElement>("#app-menu");
  const chrome = document.getElementById("window-chrome")!;
  const syncHeight = () => document.documentElement.style.setProperty("--window-chrome-height", `${chrome.offsetHeight}px`);
  syncHeight();
  new ResizeObserver(syncHeight).observe(chrome);
  const setInert = (inert: boolean) => {
    workspace.inert = inert;
    status.inert = inert;
    if (menu) menu.inert = inert;
  };
  preferencesPage = createPreferencesPage({
    onSave: (next, field) => {
      const current = localStorage.getItem(preferencesKey) ? readPreferences() : preferences;
      const updated = { ...current, [field]: next[field] };
      if (!validPdfMargins(academicPdfMargins(updated))) return false;
      applySharedPreferences(updated);
      storePreferences(preferences);
    },
    onClose: () => setInert(false),
    onCheckEnvironment: exportEnvironment,
    onTestPicGo: async (draft) => { await desk.probePicGo(draft.picgoPath); return "已连接 PicGo/PicList（127.0.0.1:36677）。"; },
    onLoadExportPaths: desk.exportToolPaths,
    onOpenThemeDirectory: desk.openThemes,
    onChooseBackground: desk.supportsDocumentWindows() ? async (scheme) => {
      const path = await desk.pickBackgroundImage();
      if (typeof path !== "string") return null;
      await desk.setBackgroundImage(scheme, path);
      await updateWindowBackground(scheme);
      return scheme === "dark" ? "已设置深色壁纸" : "已设置浅色壁纸";
    } : undefined,
    onClearBackground: desk.supportsDocumentWindows() ? async (scheme) => {
      await desk.clearBackgroundImage(scheme);
      await updateWindowBackground(scheme);
      return scheme === "dark" ? "已恢复默认深色背景" : "已恢复默认浅色背景";
    } : undefined,
    onChoosePath: async (field) => {
      const name = { pandocPath: "Pandoc", typstPath: "Typst", xelatexPath: "XeLaTeX", picgoPath: "PicGo / PicList" } as const;
      const result = await desk.pickExportTool(name[field]);
      return typeof result === "string" ? result : null;
    },
  });
  const page = preferencesPage;
  const open = page.open;
  page.open = (value, category) => { open(value, category); setInert(true); };
  document.body.append(page.element);
  window.addEventListener("storage", (event) => {
    if (event.key === preferencesKey) applySharedPreferences(readPreferences());
    if (event.key === backgroundRevisionKey && event.newValue?.startsWith(windowBackgroundScheme() + ":")) {
      void refreshWindowBackground().catch(reportError);
    }
    if (event.key === recentKey) {
      recentFiles = readSharedRecent([]);
      syncRecentMenu();
    }
  });
}

function applySharedPreferences(next: DeskPreferences): void {
  const themeChanged = next.customTheme !== preferences.customTheme
    || next.appearance !== preferences.appearance
    || next.lightTheme !== preferences.lightTheme
    || next.darkTheme !== preferences.darkTheme;
  const autosaveChanged = next.autosave !== autosaveEnabled || next.autosaveDelay * 1000 !== autosaveDebounceMs;
  Object.assign(preferences, next);
  applyEditorPreferences();
  updateTabRow();
  autosaveEnabled = next.autosave;
  autosaveDebounceMs = next.autosaveDelay * 1000;
  if (autosaveChanged) {
    autosave?.setConfig({ enabled: autosaveEnabled, debounceMs: autosaveDebounceMs });
    autosave?.notifyChange();
  }
  if (theme?.current() !== next.appearance) theme?.set(next.appearance);
  if (themeChanged) void selectCustomTheme(themeForAppearance(preferences, windowBackgroundScheme()), false);
  syncMenuChecks();
  scheduleSessionSave();
}

let sentWindowTheme: ColorScheme | null | undefined;
let windowThemeReady: Promise<void> = Promise.resolve();

function syncWindowTheme(force = false): void {
  const preference = theme?.current() ?? preferences.appearance;
  const nativeTheme = preference === "system" ? null : preference;
  const root = document.documentElement;
  const palette = nativeTheme ?? theme?.resolved() ?? "light";
  const previousPalette = root.dataset.windowTheme;
  const paletteChanged = previousPalette !== palette;
  root.dataset.windowTheme = palette;
  if (paletteChanged && activeThemeCss && themeScheme(activeThemeName) !== palette) {
    document.querySelector<HTMLStyleElement>("#user-theme")!.disabled = true;
    root.removeAttribute("data-custom-theme");
    root.style.removeProperty("--desk-wallpaper-base");
  }
  preferencesPage?.syncAppearance(preference);
  const toggle = document.querySelector<HTMLElement>("#window-appearance");
  if (toggle) {
    const label = palette === "dark" ? "切换到浅色" : "切换到深色";
    toggle.title = label;
    toggle.setAttribute("aria-label", label);
  }
  if (previousPalette && paletteChanged && preference === "system") {
    const name = themeForAppearance(preferences, palette);
    if (name !== activeThemeName) void selectCustomTheme(name, false);
  }
  if (backgroundReady && paletteChanged) {
    void refreshWindowBackground().catch(reportError);
  }
  if (!force && nativeTheme === sentWindowTheme) return;
  sentWindowTheme = nativeTheme;
  windowThemeReady = desk.setWindowTheme(nativeTheme).catch(() => {
    if (sentWindowTheme === nativeTheme) sentWindowTheme = undefined;
  });
}

let themeRequest = 0;
async function selectCustomTheme(name: string, report = true): Promise<void> {
  const request = ++themeRequest;
  try {
    const academic = academicTheme(name);
    const css = name && !academic ? await desk.readTheme(name) : "";
    if (request !== themeRequest) return;
    const scopedCss = scopeThemeCss(css);
    const canvas = css ? themeCanvas(scopedCss) : undefined;
    const scheme = name && !academic ? canvas?.scheme ?? themeScheme(name) : null;
    if (scheme) themeSchemes.set(name, scheme);
    if (!report && scheme && scheme !== windowBackgroundScheme()) {
      await selectCustomTheme(themeForAppearance(preferences, windowBackgroundScheme()), false);
      return;
    }
    const style = document.querySelector<HTMLStyleElement>("#user-theme")!;
    style.textContent = scopedCss;
    document.head.append(style);
    style.disabled = false;
    const root = document.documentElement;
    if (canvas) root.style.setProperty("--desk-wallpaper-base", canvas.color);
    else root.style.removeProperty("--desk-wallpaper-base");
    root.toggleAttribute("data-custom-theme", Boolean(css));
    if (academic) root.dataset.academicTheme = academic.variant;
    else delete root.dataset.academicTheme;
    activeThemeName = name;
    activeThemeCss = css;
    if (report) {
      preferences.customTheme = name;
      if (scheme) {
        if (scheme === "dark") preferences.darkTheme = name;
        else preferences.lightTheme = name;
        if (scheme !== windowBackgroundScheme()) {
          preferences.appearance = scheme;
          theme?.set(scheme);
        }
      }
      storePreferences(preferences);
      setStatus(academic?.label ?? (name.replace(/\.css$/i, "") || "Inklite"));
    }
    syncMenuChecks();
  } catch (error) {
    if (request !== themeRequest) return;
    if (report) reportError(error);
    else if (name) await selectCustomTheme("", false);
  }
}

function setWindowAppearance(value: ColorScheme): void {
  const next = { ...(localStorage.getItem(preferencesKey) ? readPreferences() : preferences), appearance: value };
  applySharedPreferences(next);
  storePreferences(preferences);
}

async function selectCustomThemeByIndex(index: number): Promise<void> {
  try {
    if (!appMenu) themeNames = externalThemes(await desk.listThemes());
    const name = themeNames[index];
    if (name) await selectCustomTheme(name);
  } catch (error) { reportError(error); }
}

async function refreshThemes(announce = true): Promise<void> {
  try {
    const names = externalThemes(await desk.listThemes());
    if (appMenu) {
      const schemes = await Promise.all(names.map(async (name) => {
        const cached = themeSchemes.get(name);
        if (!announce && cached) return cached;
        try {
          return themeCanvas(scopeThemeCss(await desk.readTheme(name)))?.scheme ?? externalThemeScheme(name);
        } catch {
          return externalThemeScheme(name);
        }
      }));
      names.forEach((name, i) => themeSchemes.set(name, schemes[i]));
    }
    themeNames = names;
    if (!appMenu) {
      await setRecentFiles(recentFiles);
      syncWindowTheme(true);
    }
    sentMenuChecks = "";
    syncMenuChecks();
    if (announce) setStatus("已刷新主题列表");
  } catch (error) {
    if (announce) reportError(error);
  }
}

/**
 * Every command, by name. Both doors — the native menu and the keydown handler
 * — go through here, so an action exists in exactly one place regardless of how
 * the user reached it.
 */
async function editClipboard(action: "cut" | "copy" | "paste" | "selectAll", mode: "smart" | "markdown" | "plain" = "smart"): Promise<void> {
  if (sourceMode && !document.activeElement?.matches("input, textarea")) {
    if (action === "selectAll") {
      sourceMode.selectAll();
      return;
    }
    if (action === "copy" || action === "cut") {
      await sourceMode.copy(action === "cut");
      return;
    }
  }
  const editable = "input, textarea, [contenteditable='true']";
  if (!document.activeElement?.closest(editable)) {
    if (sourceMode) sourceMode.focus();
    else editor.action((ctx) => ctx.get(editorViewCtx).focus());
  }
  if (action !== "paste") {
    document.execCommand(action);
    return;
  }
  const target = document.activeElement;
  if (!target) return;
  try {
    if (mode !== "smart") {
      const tab = tabs.active();
      const text = await navigator.clipboard.readText();
      if (!text || document.activeElement !== target || tab !== tabs.active()) return;
      if (target.matches("textarea,input")) document.execCommand("insertText", false, text);
      else if (sourceMode) sourceMode.insert(text);
      else pasteEditorText(editor, text, mode);
      return;
    }
    const transfer = new DataTransfer();
    try {
      for (const entry of await navigator.clipboard.read()) {
        for (const type of entry.types) {
          if (type === "text/plain" || type === "text/html") {
            transfer.setData(type, await (await entry.getType(type)).text());
          } else if (/^image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml)$/.test(type)) {
            const blob = await entry.getType(type);
            transfer.items.add(new File([blob], `clipboard.${type.split("/")[1]}`, { type }));
          }
        }
      }
    } catch {
      transfer.setData("text/plain", await navigator.clipboard.readText());
    }
    if (document.activeElement !== target) return;
    const unhandled = target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    if (unhandled && transfer.getData("text/plain")) document.execCommand("insertText", false, transfer.getData("text/plain"));
  } catch {
    setStatus("无法从菜单读取剪贴板，请按 Ctrl+V 粘贴。");
  }
}

async function copyCompactMarkdown(): Promise<void> {
  if (sourceMode) {
    if (liveFormat !== "markdown") {
      setStatus("切换到所见即所得后即可复制为紧凑 Markdown");
      return;
    }
    if (!(await sourceMode.copy(false, "compact"))) {
      setStatus("请先选择要复制的内容");
      return;
    }
  } else {
    const markdown = selectionToMarkdown(editor);
    if (markdown === null) {
      setStatus("请先选择要复制的内容");
      return;
    }
    const { compactMarkdown } = await import("./editor/source-copy");
    await navigator.clipboard.writeText(compactMarkdown(markdown, "compact"));
  }
  setStatus("已复制为紧凑 Markdown");
}

const ACTIONS: Record<string, () => void> = {
  menu_new: () => void doNew().catch(reportError),
  menu_exit: () => void desk.closeCurrentWindow().catch(reportError),
  menu_cut: () => void editClipboard("cut").catch(reportError),
  menu_copy: () => void editClipboard("copy").catch(reportError),
  menu_copy_markdown: () => void copyCompactMarkdown().catch(reportError),
  menu_source_add_spaces: () => sourceMode?.tidy("space"),
  menu_source_remove_spaces: () => sourceMode?.tidy("unspace"),
  menu_source_remove_blanks: () => sourceMode?.tidy("blank"),
  menu_paste: () => void editClipboard("paste"),
  menu_paste_markdown: () => void editClipboard("paste", "markdown"),
  menu_paste_plain: () => void editClipboard("paste", "plain"),
  menu_select_all: () => void editClipboard("selectAll"),
  menu_open: () => void doOpenFile(),
  menu_quick_open: () => quickOpen?.(),
  menu_close_document: () => {
    const tab = tabs.active();
    if (tab) void onCloseRequest(tab).catch(reportError);
  },
  menu_open_folder: () => void doOpenFolder(),
  menu_save: () => void doSave(),
  menu_save_as: () => void doSaveAs(),
  menu_save_all: () => void doSaveAll(),
  menu_toggle_sidebar: () => toggleSidebar(),
  menu_toggle_outline: () => selectRail("outline"),
  menu_toggle_history: () => selectRail("history"),
  menu_toggle_autosave: () => toggleAutosave(),
  menu_source: () => void toggleSource(),
  menu_focus: () => toggleWritingMode("focus"),
  menu_typewriter: () => toggleWritingMode("typewriter"),
  menu_preferences: () => showPreferences(),
  menu_document_metadata: () => editFrontMatter(),
  menu_image_settings: () => showPreferences("图像"),
  menu_open_themes: () => void desk.openThemes().catch(reportError),
  menu_refresh_themes: () => void refreshThemes(),

  menu_theme_default: () => void selectCustomTheme(""),
  menu_open_pandoc_profiles: () => void desk.openProfiles().catch(reportError),
  menu_pandoc_environment: () => void checkPandoc(),
  menu_shortcuts: () => showMessage("快捷键", "Ctrl+N 新建 · Ctrl+O 打开 · Ctrl+P 快速打开\nCtrl+S 保存 · Ctrl+Shift+S 另存 · Ctrl+W 关闭文档\nCtrl+, 偏好设置 · Ctrl+F 查找替换\nCtrl+\\ 侧栏 · Ctrl+Shift+\\ 大纲 · Ctrl+/ 源码模式\nF8 专注模式 · F9 打字机模式\nCtrl+1–6 标题 · Ctrl+B 加粗 · Ctrl+I 斜体\nCtrl+Shift+C 复制为紧凑 Markdown\nCtrl+T 插入表格 · Tab / Shift+Tab 切换单元格\nEnter 表格纵向跳格 · Shift+Enter 格内换行 · Alt+方向键 移动行列\nCtrl+Enter 跳出文末表格、插行或提交公式 · Esc 退出选区或公式编辑"),
  menu_undo: () => editHistory(false),
  menu_redo: () => editHistory(true),
  menu_zoom_in: () => setZoom(zoomIn(editorZoom)),
  menu_zoom_out: () => setZoom(zoomOut(editorZoom)),
  menu_zoom_reset: () => setZoom(ZOOM_DEFAULT),
  menu_recent_clear: () => clearRecentFiles(),
  menu_export_theme_pdf: () => void doExportThemePdf(),
  menu_export_html: () => void doExportHtml(),
  menu_export_rtf: () => void doExportRtf(),
  menu_find: () => sourceMode ? sourceMode.find() : searchBar?.open(),
  menu_about: () => void showAbout(),
};

function editRichLink(editor: Editor): void {
  if (activeState(editor).marks.has("link")) {
    editorCommands.link(editor, { href: "" });
    return;
  }
  const dialog = document.querySelector<HTMLDialogElement>("#desk-link-dialog")!;
  const input = dialog.querySelector("input")!;
  const epoch = documentEpoch;
  input.value = "";
  input.setCustomValidity("");
  input.oninput = () => input.setCustomValidity("");
  dialog.querySelector("form")!.onsubmit = (event) => {
    if (documentEpoch !== epoch || sourceMode) return;
    const href = input.value.trim();
    let protocol: string | undefined;
    try { protocol = new URL(href, "https://markdown.invalid/").protocol; } catch { /* Invalid URL */ }
    if (!href || !protocol || !["http:", "https:", "mailto:"].includes(protocol)) {
      event.preventDefault();
      input.setCustomValidity("请输入网页、电子邮件或相对链接。");
      input.reportValidity();
      return;
    }
    editorCommands.link(editor, { href });
  };
  showDeskDialog(dialog);
}

const richActions: Record<string, (editor: Editor) => void> = {
  menu_paragraph: editorCommands.paragraph,
  menu_blockquote: editorCommands.blockquote,
  menu_bullet_list: editorCommands.bulletList,
  menu_ordered_list: editorCommands.orderedList,
  menu_task_list: editorCommands.taskList,
  menu_table: (ed) => ed.action((ctx) => showTableDialog(ctx.get(editorViewCtx))),
  menu_code_block: editorCommands.codeBlock,
  menu_math_block: (ed) => insertMath(ed, true),
  menu_horizontal_rule: editorCommands.hr,
  menu_mark_bold: editorCommands.bold,
  menu_mark_italic: editorCommands.italic,
  menu_mark_strike: editorCommands.strikethrough,
  menu_mark_code: editorCommands.inlineCode,
  menu_math_inline: (ed) => insertMath(ed, false),
  menu_link: editRichLink,
  menu_clear_format: editorCommands.clearFormatting,
};

const dispatcher = new ActionDispatcher();

/**
 * Run a named action, at most once per physical trigger.
 *
 * Now that `menu.rs` carries real accelerators, one Ctrl+S arrives twice — from
 * the menu and from the webview keydown. The dispatcher collapses the pair; see
 * `actions.ts` for why both doors are kept rather than one being disabled.
 */
function runAction(id: string, source?: ActionSource): void {
  if (preferencesPage?.isOpen() || document.querySelector("dialog[open]")) return;
  // Recent-file items are generated, so they cannot live in the static ACTIONS
  // table — their ids carry an index into `recentFiles`. Matched before the
  // table lookup, and still routed through the dispatcher so a menu item with
  // an accelerator could be added later without reintroducing the double-fire.
  const recent = /^menu_recent_(\d+)$/.exec(id);
  if (recent) {
    dispatcher.dispatch(id, () => void openRecent(Number(recent[1])), source);
    return;
  }

  const heading = /^(?:menu_)?heading_([1-6])$/.exec(id);
  const formatting = id.startsWith("mark_") ? `menu_${id}` : id;
  const sourceFormat = heading ? Number(heading[1]) :
    formatting === "menu_mark_bold" ? "bold" :
    formatting === "menu_mark_italic" ? "italic" : null;
  if (sourceMode && liveFormat === "markdown" && sourceFormat !== null) {
    sourceMode.format(sourceFormat);
    return;
  }

  const richAction = heading
    ? (ed: Editor) => editorCommands.heading(ed, Number(heading[1]))
    : richActions[formatting];
  if (richAction) {
    if (!sourceMode) {
      const view = editor.action((ctx) => ctx.get(editorViewCtx));
      if (!view.composing) {
        view.focus();
        richAction(editor);
      }
    }
    return;
  }

  const pandoc = /^menu_pandoc_(pdf-typst|pdf-xelatex|latex-source|docx-standard)$/.exec(id);
  const customTheme = /^menu_theme_(\d+)$/.exec(id);
  const academic = academicThemes.find((item) => item.action === id);
  const action = pandoc ? () => void runPandoc(pandoc[1])
    : academic ? () => void selectCustomTheme(academic.name)
    : customTheme ? () => void selectCustomThemeByIndex(Number(customTheme[1]))
    : ACTIONS[id];
  if (action) dispatcher.dispatch(id, action, source);
}

function installShortcuts(): void {
  window.addEventListener("keydown", (e) => {
    const modified = e.ctrlKey || e.metaKey;
    if (e.defaultPrevented || e.isComposing || (!modified && !["F8", "F9"].includes(e.key)) || preferencesPage?.isOpen() || (e.target instanceof Element && e.target.closest("dialog"))) return;
    const id = shortcutAction(e);
    if (!id) return;
    const inputField = e.target instanceof Element && e.target.closest("input,textarea,select");
    if ((id.startsWith("mark_") || id.startsWith("heading_")) && (inputField || (sourceMode && liveFormat !== "markdown"))) return;
    if (id === "menu_copy_markdown" && inputField) return;
    if ((id === "menu_undo" || id === "menu_redo") && inputField) return;
    e.preventDefault();
    runAction(id, "key");
  });
}

async function initializeApp(): Promise<void> {
  const editorRoot = document.querySelector<HTMLElement>("#editor");
  const tabbar = document.querySelector<HTMLElement>("#tabbar");
  // The tree renders into the pane's inner scroller, not the pane itself: the
  // pane animates its width to zero on collapse while the scroller keeps the
  // stored width, so content slides out of view instead of reflowing into a
  // narrowing column.
  const sidebarEl = document.querySelector<HTMLElement>("#sidebar-body");
  if (!editorRoot || !tabbar || !sidebarEl) return;

  const launchPathReady = takeLaunchPath().catch(() => null);
  const settingsReady = loadSettings().catch(() => null);
  sidebar = new Sidebar(sidebarEl, {
    onOpenFile: (p) => void openPathOrReport(p),
    // Routed through the same action as the menu item, so the empty state's
    // button cannot drift from File → Open Folder.
    onOpenFolder: () => runAction("menu_open_folder"),
    // These three deliberately do **not** catch: the sidebar keeps its name
    // field open on a rejection and shows the message beside it, which is where
    // a bad name belongs. Swallowing the error here would leave the field
    // looking like it had worked.
    onCreateNote: (dir, name) => doCreateNote(dir, name),
    onCreateFolder: (parent, name) => doCreateFolder(parent, name),
    onRename: (path, newName) => doRenameEntry(path, newName),
    onDelete: (path, isDir) => void doDeleteEntry(path, isDir),
    suggestName: (dir) => suggestNoteName(workspaceRoot ?? dir, dir, "未命名"),
  });
  sidebar.setRoot(null, []);
  tabs = new TabManager(tabbar, {
    onDeactivate,
    onActivate,
    onCloseRequest: (tab) => void onCloseRequest(tab).catch(reportError),
  });
  updateTabRow();
  const titlebarReady = installWindowTitlebar(reportError).catch(reportError);
  const menuHost = document.getElementById("app-menu");
  if (menuHost && desk.usesInWindowMenu()) {
    menuHost.hidden = false;
    appMenu = new AppMenu(menuHost, {
      onAction: (id) => runAction(id, "menu"),
      getRecent: () => recentFiles,
      getThemes: () => themeNames,
      getThemeScheme: (name) => themeScheme(name),
      getChecks: menuChecks,
      showThemePdf: desk.supportsThemePdf(),
    });
  }

  // Theme controller is created before session restore so the restored UI
  // paints in the saved palette; persists the preference on change.
  theme = new ThemeController(() => scheduleSessionSave(), () => syncWindowTheme());
  theme.applyInitial(preferences.appearance);
  applyEditorPreferences();
  if (desk.supportsDocumentWindows()) {
    backgroundReady = true;
    void refreshWindowBackground().catch(() => {});
  }
  const customThemeReady = preferences.customTheme
    ? selectCustomTheme(preferences.customTheme, false)
    : Promise.resolve();
  applyPanes();
  loading = true;
  editor = await createEditor({
    root: editorRoot,
    initial: "",
    onChange: onEditorChange,
    extensions: [writingModes, academicPreview, imageBridge.extension, selectionTools(runAction),
      chineseTyping(() => preferences, () => liveFormat === "markdown" && !sourceMode)],
  });
  loading = false;
  statusBar = new DeskStats(() => sourceMode?.statistics() ?? editor.action((ctx) => {
    const { doc } = ctx.get(editorViewCtx).state;
    const front = liveSplit.frontMatter;
    return richStatistics(doc, front ? front.text + front.gap : "");
  }));


  const outlineEl = document.querySelector<HTMLElement>("#outline");
  if (outlineEl) outline = new Outline(outlineEl, editor, editorRoot, () => sourceMode);
  const historyEl = document.querySelector<HTMLElement>("#history");
  if (historyEl) {
    history = new History(
      historyEl,
      { list: listHistory, read: readSnapshot, restore: restoreVersion },
      { now: () => Date.now(), confirm: (message) => confirmDiscard(message) },
    );
  }
  const searchEl = document.querySelector<HTMLElement>("#searchbar");
  if (searchEl) searchBar = new SearchBar(searchEl, editor);
  // Its own row in #main, between the search bar and the editor: the banner
  // belongs above the document, not inside the surface that scrolls away.
  const conflictEl = document.querySelector<HTMLElement>("#conflictbar");
  if (conflictEl) conflictBar = new ConflictBar(conflictEl);

  autosave = new AutosaveScheduler(
    {
      snapshotDirtyBuffers: recoverySnapshot,
      writeJournal: (entries) => {
        journalWrite = journalWrite.catch(() => {}).then(() => {
          if (closingWindow) return;
          return entries.length ? saveRecovery(entries) : clearRecovery();
        });
        return journalWrite;
      },
      saveDirtySaved: async () => {
        // Autosave is the write path that must never guess: it runs with the
        // user's attention elsewhere, so writing over an external change here is
        // precisely the silent overwrite §3 forbids. It must not *recreate* a
        // vanished file either — `selectSavable` excludes both, for Save All as
        // well as here. "Save to recreate it" is a promise about a focused save;
        // until the user makes one the buffer's safety net is the recovery
        // journal, which `markRemovedOnDisk` arms when the file disappears.
        if (closingWindow) return;
        const { writable } = await reconcileWritableTabs();
        if (closingWindow) return;
        await saveTabsToDisk(writable.filter((tab) => !recoveredTabs.has(tab)));
        updateTitle();
        renderConflictBar();
      },
      reportError: (err) => setStatus(`自动保存失败：${String(err)}`),
    },
    { enabled: autosaveEnabled, debounceMs: autosaveDebounceMs },
  );


  document.getElementById("window-title")?.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    appMenu?.dismiss();
    const path = tabs.active()?.path;
    const anchor = (event.currentTarget as HTMLElement).getBoundingClientRect();
    openContextMenu({
      x: event.clientX || anchor.left,
      y: event.clientY || anchor.bottom,
      entries: [{
        label: "打开文件所在位置",
        disabled: !path || !desk.supportsDocumentWindows(),
        title: path ? undefined : "保存文件后可打开所在位置",
        onSelect: () => { if (path) void desk.openOutput(path, true).catch(reportError); },
      }],
    });
  });
  document.querySelector("#btn-toggle-sidebar")?.addEventListener("click", toggleSidebar);
  document.querySelectorAll<HTMLElement>("[data-desk-panel]").forEach((control) => {
    control.addEventListener("click", () => {
      const panel = control.dataset.deskPanel;
      if (panel === "files") setPanes({ ...panes, sidebarVisible: true, railVisible: false, lastOpened: "sidebar" });
      else if (panel === "outline" || panel === "history") selectRail(panel, false);
    });
  });
  document.querySelector("#btn-source")?.addEventListener("click", () => void toggleSource());
  document.querySelector("#desk-frontmatter-edit")?.addEventListener("click", editFrontMatter);
  document.querySelectorAll("[data-cancel]").forEach((button) => {
    button.addEventListener("click", () => button.closest("dialog")?.close());
  });
  document.querySelector("#source-editor")?.addEventListener("paste", (event) => {
    const e = event as ClipboardEvent;
    const picture = Array.from(e.clipboardData?.files ?? []).find((item) => item.type.startsWith("image/"));
    if (!picture) return;
    e.preventDefault();
    e.stopPropagation();
    void insertSourceImage(async (path) => saveClipboardImage(Array.from(new Uint8Array(await picture.arrayBuffer())), path));
  }, true);
  quickOpen = installQuickOpen(quickFiles, (path) => void openPathOrReport(path), () => void doOpenFile());
  installPreferences();
  installShortcuts();
  installResizers();
  installLinkOpener(editorRoot);
  installEditorContextMenu(editorRoot, {
    state: () => ({
      selected: sourceMode?.hasSelection() ?? editor.action((ctx) => !ctx.get(editorViewCtx).state.selection.empty),
      compact: !sourceMode || liveFormat === "markdown",
    }),
    run: (id) => runAction(id, "menu"),
  });
  const appearanceToggle = document.querySelector("#window-appearance");
  appearanceToggle?.addEventListener("mousedown", (event) => event.preventDefault());
  appearanceToggle?.addEventListener("click", () => {
    setWindowAppearance(windowBackgroundScheme() === "dark" ? "light" : "dark");
  });
  if (!appMenu) void onMenuAction((id) => runAction(id, "menu")).catch(() => {});
  // Guard against losing unsaved work on close, and clear the recovery journal
  // on every clean close so a leftover journal always means "we crashed" (§3).
  const closeGuardReady = installCloseGuard(
    () => {
      if (!sourceMode) flushMath(editor);
      const draft = document.querySelector<HTMLTextAreaElement>("#desk-frontmatter-dialog[open] textarea");
      const dirty = tabs.list().filter((tab) => tab.dirty).length;
      return dirty + (draft && draft.value !== draft.defaultValue && !tabs.active()?.dirty ? 1 : 0);
    },
    async () => {
      closingWindow = true;
      await journalWrite.catch(() => {});
      await saveCurrentSession().catch(() => {});
      if (unappliedRecovery.length) await saveRecovery(unappliedRecovery);
      else await clearRecovery();
    },
  ).catch(() => {});

  const renameListenerReady = onDocumentRenamed(applyDocumentRename).catch(() => {});
  const [launchPath, settingsSnapshot] = await Promise.all([
    launchPathReady, settingsReady, titlebarReady, closeGuardReady, renameListenerReady,
  ]);
  const settings = await restoreSettings(settingsSnapshot, isPrimaryWindow && launchPath === null);
  await recoverCrashedBuffers().catch(reportError);
  if (isPrimaryWindow) {
    await restoreDocuments(preferences.startup === "restore" ? settings : null, launchPath);
  } else if (launchPath) {
    await loadPath(launchPath).catch(reportError);
  }

  if (!tabs.active()) {
    const welcome = isPrimaryWindow && firstRun && preferences.startup !== "blank";
    openDocument(null, welcome ? "欢迎" : "未命名", welcome ? FIRST_RUN : EMPTY);
  }
  restoringSession = false;
  scheduleSessionSave();

  if (preferences.defaultMode === "source") await toggleSource();

  if (desk.supportsDocumentWindows()) {
    const drain = async () => {
      for (const path of await desk.takeOpenRequests()) void openPathOrReport(path, true);
    };
    await onOpenFile(() => void drain().catch(reportError)).then(drain).catch(reportError);
  }

  // Dropping notes on the window opens them. A drop is the one open path with
  // no file-type filter in front of it, so `selectOpenable` is an allowlist —
  // and a drop of five files where two are notes reports as much rather than
  // appearing to have half-worked.
  void onFilesDropped((paths, point) => {
    const openable = selectOpenable(paths);
    const pictures = paths.filter((path) => /\.(?:png|jpe?g|webp|gif|bmp|svg)$/i.test(path));
    if (openable.length === 0 && pictures.length) {
      const epoch = documentEpoch;
      void (async () => {
        for (const file of pictures) {
          if (epoch !== documentEpoch) break;
          const save = (path: string) => desk.saveDroppedImage(path, file);
          if (sourceMode) await insertSourceImage(save);
          else await imageBridge.insert(editor, save, point);
        }
      })().catch(reportError);
      return;
    }
    if (openable.length === 0) {
      setStatus(
        paths.length > 0 ? "拖入的文件中没有 Markdown、HTML 或图片" : "",
      );
      return;
    }
    void (async () => {
      let opened = 0;
      for (const path of openable) if (await openPathOrReport(path)) opened++;
      const skipped = paths.length - openable.length;
      // A failed open already put its own message up; only overwrite it with a
      // summary that still mentions it.
      if (skipped > 0 || opened < openable.length) {
        const failed = openable.length - opened;
        setStatus(
          `已打开 ${opened} 个文件` +
            (skipped > 0 ? `，跳过 ${skipped} 个` : "") +
            (failed > 0 ? `，${failed} 个打开失败` : ""),
        );
      }
    })();
  }).catch(() => {});

  await customThemeReady;
}

window.addEventListener("DOMContentLoaded", () => {
  void initializeApp().catch(reportError).finally(async () => {
    await Promise.all([windowThemeReady, backgroundLoad.catch(reportError)]);
    const root = document.documentElement;
    const hasWallpaper = root.hasAttribute("data-background-image");
    if (hasWallpaper) root.setAttribute("data-wallpaper-revealing", "");
    await desk.showCurrentWindow(hasWallpaper);
    if (hasWallpaper) {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        root.removeAttribute("data-wallpaper-revealing");
      }));
    }
    if (window.requestIdleCallback) {
      window.requestIdleCallback(() => void refreshThemes(false), { timeout: 1000 });
    } else {
      void refreshThemes(false);
    }
  }).catch(console.error);
});
