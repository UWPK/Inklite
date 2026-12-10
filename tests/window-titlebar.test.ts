import { afterEach, beforeEach, expect, it, vi } from "vitest";
import appHtml from "../app.html?raw";
import { installWindowTitlebar, showDeskDialog } from "../src/ui/window-titlebar";

const { isTauri, win } = vi.hoisted(() => ({
  isTauri: vi.fn(),
  win: {
    isDecorated: vi.fn(),
    isMaximized: vi.fn(),
    startDragging: vi.fn(),
    minimize: vi.fn(),
    toggleMaximize: vi.fn(),
    close: vi.fn(),
    onResized: vi.fn(),
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => win }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows");
  const markup = new DOMParser().parseFromString(appHtml, "text/html");
  document.body.append(markup.querySelector("#window-chrome")!);
  isTauri.mockReturnValue(true);
  win.isDecorated.mockResolvedValue(false);
  win.isMaximized.mockResolvedValue(false);
  win.onResized.mockResolvedValue(() => {});
  win.startDragging.mockResolvedValue(undefined);
  win.minimize.mockResolvedValue(undefined);
  win.toggleMaximize.mockResolvedValue(undefined);
  win.close.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("connects Windows title-bar buttons and reflects the actual maximized state", async () => {
  const onError = vi.fn();
  await installWindowTitlebar(onError);
  const bar = document.querySelector<HTMLElement>("#window-titlebar")!;
  const max = bar.querySelector<HTMLButtonElement>("#window-maximize")!;
  expect(bar.hidden).toBe(false);
  expect(max.title).toBe("最大化");
  win.isMaximized.mockResolvedValue(true);
  max.click();
  win.onResized.mock.calls[0][0]();
  await vi.waitFor(() => expect(max.title).toBe("还原窗口"));
  expect(win.toggleMaximize).toHaveBeenCalledOnce();
  expect(max.children[0].hasAttribute("hidden")).toBe(true);
  expect(max.children[1].hasAttribute("hidden")).toBe(false);

  win.isMaximized.mockResolvedValue(false);
  win.onResized.mock.calls[0][0]();
  await vi.waitFor(() => expect(max.title).toBe("最大化"));

  bar.querySelector<HTMLButtonElement>("#window-minimize")!.click();
  bar.querySelector<HTMLButtonElement>("#window-close")!.click();
  expect(win.minimize).toHaveBeenCalledOnce();
  expect(win.close).toHaveBeenCalledOnce();
  expect(onError).not.toHaveBeenCalled();
});

it("coalesces resize bursts and cancels pending queries on page hide", async () => {
  vi.useFakeTimers();
  try {
    const unlisten = vi.fn();
    win.onResized.mockResolvedValue(unlisten);
    await installWindowTitlebar(vi.fn());
    const resized = win.onResized.mock.calls[0][0];
    win.isMaximized.mockResolvedValue(true);
    for (let i = 0; i < 30; i++) resized();
    expect(win.isMaximized).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(win.isMaximized).toHaveBeenCalledTimes(2);
    expect(document.querySelector<HTMLButtonElement>("#window-maximize")!.title).toBe("还原窗口");
    resized();
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(100);
    expect(win.isMaximized).toHaveBeenCalledTimes(2);
    expect(unlisten).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
it("leaves browser and native-caption windows without in-page window controls", async () => {
  win.isDecorated.mockResolvedValue(true);
  await installWindowTitlebar(vi.fn());
  isTauri.mockReturnValue(false);
  await installWindowTitlebar(vi.fn());
  expect(document.querySelector<HTMLElement>("#window-titlebar")!.hidden).toBe(true);
  expect(win.isDecorated).toHaveBeenCalledOnce();
  expect(win.onResized).not.toHaveBeenCalled();
});

it("keeps the titlebar in place while the dialog owns the workspace", async () => {
  const unlisten = vi.fn();
  win.onResized.mockResolvedValue(unlisten);
  await installWindowTitlebar(vi.fn());
  const chrome = document.querySelector("#window-chrome")!;
  const bar = document.querySelector("#window-titlebar")!;
  const dialog = document.createElement("dialog");
  dialog.show = () => { dialog.open = true; };
  document.body.append(dialog);
  showDeskDialog(dialog);
  expect(dialog.contains(bar)).toBe(false);
  expect(chrome.contains(bar)).toBe(true);
  expect(document.querySelector(".desk-dialog-shade")).not.toBeNull();
  dialog.open = false;
  dialog.dispatchEvent(new Event("close"));
  expect(bar.parentElement).toBe(document.querySelector("#window-toolbar"));
  expect(document.querySelector(".desk-dialog-shade")).toBeNull();
  window.dispatchEvent(new Event("pagehide"));
  expect(unlisten).toHaveBeenCalledOnce();
});

it("drags from caption and blank chrome while leaving buttons and menu interactive", async () => {
  await installWindowTitlebar(vi.fn());
  for (const selector of [".desk-window-caption", ".desk-window-drag", "#window-toolbar", "#window-title"]) {
    document.querySelector(selector)!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, detail: 1 }));
  }
  expect(win.startDragging).toHaveBeenCalledTimes(4);
  document.querySelector("#window-minimize")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, detail: 1 }));
  document.querySelector("#app-menu")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, detail: 1 }));
  document.querySelector(".desk-window-drag")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 2, detail: 1 }));
  expect(win.startDragging).toHaveBeenCalledTimes(4);
  document.querySelector(".desk-window-drag")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, detail: 2 }));
  expect(win.toggleMaximize).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event("pagehide"));
});