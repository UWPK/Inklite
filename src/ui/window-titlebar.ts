import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

const openDialogs: HTMLDialogElement[] = [];
const inertBeforeDialog = new Map<HTMLElement, boolean>();

/** Keep window controls in the title bar while the dialog owns the workspace. */
export function showDeskDialog(dialog: HTMLDialogElement): void {
  if (dialog.open) return;
  const focus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const shade = document.createElement("div");
  shade.className = "desk-dialog-shade";
  document.body.append(shade);
  if (!openDialogs.length) {
    for (const area of document.querySelectorAll<HTMLElement>("#workspace, #statusbar, .preferences-page")) {
      inertBeforeDialog.set(area, area.inert);
      area.inert = true;
    }
  }
  openDialogs[openDialogs.length - 1]?.setAttribute("inert", "");
  openDialogs.push(dialog);
  dialog.dataset.deskDialog = "";
  dialog.show();
  const keydown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || openDialogs[openDialogs.length - 1] !== dialog) return;
    event.preventDefault();
    event.stopPropagation();
    dialog.dispatchEvent(new Event("cancel", { cancelable: true })) && dialog.close();
  };
  document.addEventListener("keydown", keydown, true);
  dialog.addEventListener("close", () => {
    document.removeEventListener("keydown", keydown, true);
    shade.remove();
    const index = openDialogs.indexOf(dialog);
    if (index >= 0) openDialogs.splice(index, 1);
    openDialogs[openDialogs.length - 1]?.removeAttribute("inert");
    if (!openDialogs.length) {
      for (const [area, inert] of inertBeforeDialog) area.inert = inert;
      inertBeforeDialog.clear();
    }
    if (focus?.isConnected && (!openDialogs.length || openDialogs[openDialogs.length - 1]?.contains(focus))) focus.focus();
  }, { once: true });
}

export async function installWindowTitlebar(onError: (error: unknown) => void): Promise<void> {
  if (!isTauri() || !/\bWindows\b/i.test(navigator.userAgent)) return;
  const win = getCurrentWindow();
  if (await win.isDecorated()) return;

  const chrome = document.querySelector<HTMLElement>("#window-chrome")!;
  const bar = document.querySelector<HTMLElement>("#window-titlebar")!;
  const onCaptionMouseDown = (event: MouseEvent) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    if (event.target.closest("button, #app-menu, .desk-app-menu-panel")) return;
    if (event.detail === 2) {
      void win.toggleMaximize().then(syncMaximize).catch(onError);
    } else if (event.detail === 1) {
      void win.startDragging().catch(onError);
    }
  };
  const minimize = bar.querySelector<HTMLButtonElement>("#window-minimize")!;
  const maximize = bar.querySelector<HTMLButtonElement>("#window-maximize")!;
  const close = bar.querySelector<HTMLButtonElement>("#window-close")!;

  let request = 0;
  let resizeTimer: ReturnType<typeof setTimeout> | undefined;
  const syncMaximize = async () => {
    const revision = ++request;
    const maximized = await win.isMaximized();
    if (revision !== request) return;
    const label = maximized ? "还原窗口" : "最大化";
    maximize.title = label;
    maximize.setAttribute("aria-label", label);
    maximize.children[0].toggleAttribute("hidden", maximized);
    maximize.children[1].toggleAttribute("hidden", !maximized);
  };

  chrome.addEventListener("mousedown", onCaptionMouseDown);
  minimize.onclick = () => void win.minimize().catch(onError);
  maximize.onclick = () => void win.toggleMaximize().then(syncMaximize).catch(onError);
  close.onclick = () => void win.close().catch(onError);
  const unlisten = await win.onResized(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => void syncMaximize().catch(onError), 100);
  });
  window.addEventListener("pagehide", () => {
    request++;
    chrome.removeEventListener("mousedown", onCaptionMouseDown);
    clearTimeout(resizeTimer);
    unlisten();
  }, { once: true });
  await syncMaximize();
  bar.hidden = false;
  bar.closest("#window-chrome")?.setAttribute("data-custom-caption", "");
}
