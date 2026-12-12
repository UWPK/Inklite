// Thin, typed wrappers around Tauri's `invoke()` and dialogs. Per CLAUDE.md
// §5/§10 the frontend never touches the filesystem directly — every backend
// command and its argument shape is declared here, in one place.
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, message, open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import type { RecoveryEntry } from "./autosave";

export type { UnlistenFn } from "@tauri-apps/api/event";

export interface OpenedFile {
  path: string;
  content: string;
}

/** A node in the workspace tree (mirrors Rust `vaultscan::FileNode`). */
export interface FileNode {
  name: string;
  path: string;
  is_dir: boolean;
  children: FileNode[];
}

/** Payload of the `workspace:change` event (mirrors Rust `ChangeEvent`). */
export interface WorkspaceChange {
  kind: "create" | "modify" | "remove" | "other";
  paths: string[];
}

const MARKDOWN_FILTER = { name: "Markdown", extensions: ["md", "markdown"] };
const HTML_FILTER = { name: "HTML", extensions: ["html", "htm"] };
/** Everything Toril opens, listed first so the picker shows all of it. */
const DOCUMENT_FILTER = {
  name: "Markdown 和 HTML",
  extensions: [...MARKDOWN_FILTER.extensions, ...HTML_FILTER.extensions],
};

/** Read a UTF-8 markdown file. */
export function openFile(path: string): Promise<OpenedFile> {
  return invoke<OpenedFile>("open_file", { path });
}

/** Atomically write `content` to an existing path (§3.1). */
export function saveFile(path: string, content: string, expected?: { contents: string | null }): Promise<boolean> {
  return invoke<boolean>("save_file", { path, content, expected });
}

/**
 * Native "save" picker for Save As. Returns the chosen path, or `null` if the
 * user cancelled. Like {@link pickFileToOpen} it only yields a path: the caller
 * serializes for the *chosen* extension and writes through {@link saveFile}, so
 * an HTML tab saved as `.md` is written as markdown, not HTML in a `.md` file.
 */
export async function pickSavePath(
  defaultName: string,
  format: "markdown" | "html",
): Promise<string | null> {
  const filters = format === "html" ? [HTML_FILTER, MARKDOWN_FILTER] : [MARKDOWN_FILTER, HTML_FILTER];
  const selected = await saveDialog({ defaultPath: defaultName, filters });
  return selected ?? null;
}

/**
 * Native "open" picker. Returns the selected path, or `null` if cancelled.
 * The picker only yields a path; the actual read still happens in Rust via
 * {@link openFile}, keeping all disk access in the backend.
 */
export async function pickFileToOpen(): Promise<string | null> {
  const selected = await openDialog({
    multiple: false,
    directory: false,
    filters: [DOCUMENT_FILTER, MARKDOWN_FILTER, HTML_FILTER],
  });
  return typeof selected === "string" ? selected : null;
}

/** Recursively list the markdown tree under `path` (§5 `open_folder`). */
export function openFolder(path: string): Promise<FileNode[]> {
  return invoke<FileNode[]>("open_folder", { path });
}

/**
 * Create an empty note called `name` inside `dir` (§5, ROADMAP II.12).
 *
 * `name` may omit the extension — Rust adds `.md`. Rejects, rather than
 * overwrites, an existing file, and rejects a `dir` outside `vaultRoot`; both
 * rules live in `crates/fileops` so there is one place they are enforced and
 * one place they are tested. Resolves to the new note's path.
 */
export function createNote(vaultRoot: string, dir: string, name: string): Promise<string> {
  return invoke<string>("create_note", { vaultRoot, dir, name });
}

/** Create a folder called `name` inside `parent`. Resolves to its path. */
export function createFolder(vaultRoot: string, parent: string, name: string): Promise<string> {
  return invoke<string>("create_folder", { vaultRoot, parent, name });
}

/**
 * A note name not currently taken in `dir` — `Untitled.md`, `Untitled 2.md`, …
 *
 * Only a suggestion for the inline field's initial value; {@link createNote}
 * still refuses a collision.
 */
export function suggestNoteName(
  vaultRoot: string,
  dir: string,
  stem: string,
): Promise<string> {
  return invoke<string>("suggest_note_name", { vaultRoot, dir, stem });
}

/**
 * Rename the file or folder at `path` to `newName`, in the same parent.
 *
 * Resolves to the new path. Version history follows the note (or every note
 * under a renamed folder) via `snapshots::rekey`, best-effort — see
 * `commands/entries.rs`. Refuses to overwrite a different existing entry.
 */
export function renameEntry(
  vaultRoot: string,
  path: string,
  newName: string,
): Promise<string> {
  return invoke<string>("rename_entry", { vaultRoot, path, newName });
}

/** A soft-deleted item in the workspace trash (mirrors Rust `trashbin::TrashEntry`). */
export interface TrashEntry {
  id: string;
  original_path: string;
  name: string;
  deleted_at: number;
}

/**
 * Soft-delete `path` into `<vaultRoot>/.trash/` (§3). Resolves to the entry,
 * whose `id` is what {@link restoreFromTrash} takes — which is what makes the
 * delete undoable rather than merely recoverable-if-you-know-where-to-look.
 */
export function moveToTrash(vaultRoot: string, path: string): Promise<TrashEntry> {
  return invoke<TrashEntry>("move_to_trash", { vaultRoot, path });
}

/** The workspace trash, newest first. */
export function listTrash(vaultRoot: string): Promise<TrashEntry[]> {
  return invoke<TrashEntry[]>("list_trash", { vaultRoot });
}

/**
 * Restore trash entry `id` to its original path. Resolves to that path; rejects
 * (without clobbering) if a file has since reappeared there.
 */
export function restoreFromTrash(vaultRoot: string, id: string): Promise<string> {
  return invoke<string>("restore_from_trash", { vaultRoot, id });
}

/** Start watching `path` for external changes; events arrive via {@link onWorkspaceChange}. */
export function watchFolder(path: string, documentOnly = false): Promise<void> {
  return invoke<void>("watch_folder", { path, documentOnly });
}

export function unwatchDocumentFolder(path: string): Promise<void> {
  return invoke<void>("unwatch_document_folder", { path });
}

/** Native folder picker. Returns the chosen path, or `null` if cancelled. */
export async function pickFolder(): Promise<string | null> {
  const selected = await openDialog({ directory: true, multiple: false });
  return typeof selected === "string" ? selected : null;
}

/** Subscribe to external workspace changes. Resolves to an unlisten function. */
export function onWorkspaceChange(
  handler: (change: WorkspaceChange) => void,
): Promise<UnlistenFn> {
  return getCurrentWindow().listen<WorkspaceChange>("workspace:change", (event) => handler(event.payload));
}

export function onDocumentRenamed(handler: (from: string, to: string) => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen<{ from: string; to: string }>("document-renamed", ({ payload }) => {
    handler(payload.from, payload.to);
  });
}

/** Subscribe to native menu clicks; the payload is the item id (`menu_*`, §8). */
export function onMenuAction(handler: (id: string) => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen<string>("menu", (event) => handler(event.payload));
}

/**
 * Consume the file Toril was launched with via double-click / "Open with" (§5).
 * Resolves to the path once, then `null` on subsequent calls (the backend clears
 * it so a session restore can't reopen a closed file). `null` on a normal launch.
 */
export function takeLaunchPath(): Promise<string | null> {
  return invoke<string | null>("take_launch_path");
}

/**
 * Subscribe to file-open requests forwarded from a *second* launch while Toril is
 * already running (single-instance, §5). The frontend drains the native queue.
 */
export function onOpenFile(handler: () => void): Promise<UnlistenFn> {
  return getCurrentWindow().listen("open-file-queued", handler);
}

/**
 * Guard the window's close button: when `hasUnsaved()` reports dirty documents,
 * intercept the close, ask for confirmation, and only then destroy the window
 * (§3 data safety). Returns once the handler is registered.
 */
export async function installCloseGuard(
  hasUnsaved: () => number,
  onClose?: () => Promise<void>,
): Promise<UnlistenFn> {
  const win = getCurrentWindow();
  let closing = false;
  return win.onCloseRequested(async (event) => {
    event.preventDefault();
    if (closing) return;
    closing = true;
    try {
      const dirty = hasUnsaved();
      if (dirty > 0 && !(await ask(`${dirty} 个文档有未保存的更改。要关闭而不保存吗？`, {
        title: "Inklite",
        kind: "warning",
      }))) return;
      await onClose?.().catch(() => {});
      await win.destroy();
    } finally {
      closing = false;
    }
  });
}

/**
 * Ask the user to confirm an action that would discard unsaved work.
 *
 * Native, like the close guard's prompt and for the same reason: this is the
 * question that must not be missable, and an in-page banner can be scrolled
 * past or ignored. It is deliberately the *only* native dialog the file
 * operations use — every other decision they need is answered inline in the
 * sidebar, where it can be driven by the headless gates.
 */
export function confirmDiscard(question: string): Promise<boolean> {
  return ask(question, { title: "Inklite", kind: "warning" });
}

/** Show the native "About Toril" dialog (Help menu). */
export async function showAbout(): Promise<void> {
  let version = "";
  try {
    version = await getVersion();
  } catch {
    // version unavailable (e.g. dev) — show without it
  }
  const heading = version ? `Inklite v${version}` : "Inklite";
  await message(`${heading}\n基于 Toril 的轻量 Markdown 编辑器。`, {
    title: "关于 Inklite",
    kind: "info",
  });
}

/**
 * Rebuild the native menu so File → Open Recent lists `paths`.
 *
 * The whole menu is replaced (muda submenus are built, not mutated), so this is
 * called only when the list actually changes. Items are identified by index —
 * `menu_recent_3` — and the frontend resolves that against its own list, so an
 * arbitrary path never has to survive a round trip through a menu id.
 */
/**
 * Tick the View menu's toggles to match the app (keys are menu item ids). The
 * menu cannot ask; without this every toggle showed unticked whatever its state.
 */
export function setMenuChecks(checks: Record<string, boolean>): Promise<void> {
  return invoke<void>("set_menu_checks", { checks });
}

export function setRecentFiles(paths: string[]): Promise<void> {
  return invoke<void>("set_recent_files", { paths });
}

/**
 * Files dropped onto the window.
 *
 * The webview's own HTML5 drop events don't carry real paths (a `File` object
 * has no filesystem location), so this comes from Tauri's native drag-drop
 * instead — which is also the only version that can hand the paths to the Rust
 * side, where all disk access lives (§10). Callers filter with
 * `paths.selectOpenable` before doing anything with them.
 */
export async function onFilesDropped(
  handler: (paths: string[], point?: { left: number; top: number }) => void,
): Promise<UnlistenFn> {
  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  return getCurrentWebview().onDragDropEvent((event) => {
    if (event.payload.type !== "drop") return;
    const { paths, position } = event.payload;
    const scale = window.devicePixelRatio || 1;
    handler(paths, { left: position.x / scale, top: position.y / scale });
  });
}

/**
 * Hand a URL to the OS default browser.
 *
 * **Callers must have checked it first.** `src/links.ts` owns that decision and
 * allows only http/https/mailto; this wrapper deliberately does no validation
 * of its own, so there is exactly one place the rule lives and no second,
 * quietly-weaker copy of it. An opened `.md` is untrusted (§3.3), and the shell
 * acts on far more than web addresses.
 */
export async function openExternal(url: string): Promise<void> {
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}

/** Persisted session + preferences (mirrors Rust `settings::Settings`, §5). */
export interface Settings {
  version: number;
  last_folder: string | null;
  open_files: string[];
  active_file: string | null;
  /** Theme preference: "system" | "light" | "dark". `null` ⇒ frontend default. */
  theme: string | null;
  /** Whether the workspace sidebar is shown. `null` ⇒ visible (default). */
  sidebar_visible: boolean | null;
  /** Sidebar width in px. `null` ⇒ frontend default; clamped on restore. */
  sidebar_width: number | null;
  /** Whether the right-hand rail is shown. `null` ⇒ migrate from the legacy pair. */
  rail_visible: boolean | null;
  /** Rail width in px. `null` ⇒ frontend default; clamped on restore. */
  rail_width: number | null;
  /** Which panel the rail shows: "outline" | "history". `null` ⇒ outline. */
  rail_tab: string | null;
  /**
   * Legacy (pre-`feat/chrome-ux`) independent panel flags. Read once to migrate
   * into `rail_visible` / `rail_tab`, then never written again — see
   * `restorePaneState` for why the fallback must stay one-directional.
   */
  outline_visible: boolean | null;
  /** Legacy; see {@link Settings.outline_visible}. */
  history_visible: boolean | null;


  /** Whether debounced autosave is enabled. `null` ⇒ off (default). */
  autosave: boolean | null;
  /** Autosave/journal debounce in ms. `null` ⇒ 2000 (default). */
  autosave_debounce_ms: number | null;
  /** Writing-surface zoom multiplier. `null` ⇒ 1. Normalized on load. */
  editor_zoom: number | null;
  /**
   * Recently opened files, newest first. Paths only, never contents (§3.2).
   * Typed as `unknown` deliberately: this is the one settings field with
   * unbounded shape, and `recent.normalizeRecent` is what turns it into a list.
   * Declaring it `string[]` here would be a claim about a file on disk that
   * nothing checks.
   */
  recent_files: unknown;
}

/** Load persisted settings; resolves to defaults if none exist or the file is corrupt. */
export function loadSettings(): Promise<Settings> {
  return invoke<Settings>("load_settings");
}

/** Atomically persist settings (§3.1). Best-effort — callers ignore failures. */
export function saveSettings(settings: Settings): Promise<void> {
  return invoke<void>("save_settings", { settings });
}

/**
 * Render canonical markdown to an HTML *body* fragment via comrak (Rust, §7).
 * The result is UNTRUSTED HTML — the caller MUST pass it through `sanitizeHtml`
 * (§3.3) before it reaches the DOM or a written file. No disk access here.
 */
export function markdownToHtml(content: string): Promise<string> {
  return invoke<string>("markdown_to_html", { content });
}

/**
 * Prompt for a destination and atomically write an already-built, already-
 * sanitized standalone HTML document (§3.1/§3.3). Returns the chosen path, or
 * `null` if the user cancelled.
 */
export function exportHtml(html: string, defaultName: string): Promise<string | null> {
  return invoke<string | null>("export_html", { html, defaultName });
}

/**
 * Render canonical markdown to RTF and atomically write it to a chosen path —
 * all in Rust (§7). Unlike HTML, RTF needs no frontend sanitization (it is inert
 * and generated by us). Returns the chosen path, or `null` if cancelled.
 */
export function exportRtf(content: string, defaultName: string): Promise<string | null> {
  return invoke<string | null>("export_rtf", { content, defaultName });
}

/**
 * Persist a pasted image beside `docPath` (in `assets/`) and resolve to the
 * Markdown-relative path to link with `![](…)` (§6). `bytes` is the raw image
 * data as a byte array. All disk access stays in Rust.
 */
export function saveClipboardImage(bytes: number[], docPath: string): Promise<string> {
  return invoke<string>("save_clipboard_image", { bytes, docPath });
}

/** Persist the crash-recovery journal atomically to the app config dir (§3). */
export function saveRecovery(entries: RecoveryEntry[]): Promise<void> {
  return invoke<void>("save_recovery", { entries });
}

/** Load the crash-recovery journal; resolves to [] when none exists or on corruption. */
export function loadRecovery(): Promise<RecoveryEntry[]> {
  return invoke<RecoveryEntry[]>("load_recovery");
}

/** Delete the recovery journal — the clean-shutdown sentinel. */
export function clearRecovery(): Promise<void> {
  return invoke<void>("clear_recovery");
}

/**
 * `"missing"` means the file is gone, which is the opposite instruction to a
 * read *failure*: an unreadable file blocks writes, a deleted one is recreated
 * by the next save. The backend separates them so the frontend never has to
 * guess from an error string.
 */
export type MergeOutcome = "unchanged" | "theirsOnly" | "merged" | "conflict" | "missing";

export interface MergeReport {
  outcome: MergeOutcome;
  /** The merged text. Present only for `"merged"`. */
  content: string | null;
  /** Bytes now on disk. Present for everything except `"unchanged"`/`"missing"`. */
  theirs: string | null;
}

/**
 * Three-way merge the file at `path` against `base` and `mine`. Reads only —
 * this never writes, so calling it is always safe (§5 contract).
 */
export function mergeExternal(path: string, base: string, mine: string): Promise<MergeReport> {
  return invoke<MergeReport>("merge_external", { path, base, mine });
}

/** Park `content` beside `path` as a `… (conflict <ts>)` file. Returns its path. */
export function writeConflictCopy(path: string, content: string): Promise<string> {
  // getTimezoneOffset is west-positive; the command wants east-positive, so the
  // copy's name carries the user's clock time rather than UTC.
  const utcOffsetMinutes = -new Date().getTimezoneOffset();
  return invoke<string>("write_conflict_copy", { path, content, utcOffsetMinutes });
}

/** One stored version of a note (mirrors Rust `snapshots::SnapshotMeta`, §5). */
export interface SnapshotMeta {
  /** sha256 (hex) of the raw content — the version id. */
  hash: string;
  /** Save time, epoch milliseconds. */
  saved_at: number;
  /** Raw byte length. */
  size: number;
}

/** Versions of the note at `path`, newest first (empty if none). */
export function listHistory(path: string): Promise<SnapshotMeta[]> {
  return invoke<SnapshotMeta[]>("list_history", { path });
}

/** The exact stored content of version `hash` for `path` (for the diff view). */
export function readSnapshot(path: string, hash: string): Promise<string> {
  return invoke<string>("read_snapshot", { path, hash });
}

/**
 * Restore version `hash` to the note at `path`. The current on-disk content is
 * snapshotted first (restore is undoable, §3), then the version is written
 * atomically. Callers reload the buffer afterwards.
 */
export function restoreSnapshot(path: string, hash: string): Promise<void> {
  return invoke<void>("restore_snapshot", { path, hash });
}

export function openLocalReference(path: string, line: number | null): Promise<boolean> {
  return invoke<boolean>("open_local_reference", { path, line });
}
