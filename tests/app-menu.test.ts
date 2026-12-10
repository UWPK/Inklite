import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppMenu, type AppMenuOptions } from "../src/ui/app-menu";

let menu: AppMenu;
let host: HTMLElement;
let editor: HTMLInputElement;
let action: ReturnType<typeof vi.fn>;
let recent: string[];
let themes: string[];
let checks: Record<string, boolean>;

beforeEach(() => {
  editor = document.createElement("input"); document.body.append(editor); editor.focus();
  host = document.createElement("nav"); document.body.append(host);
  action = vi.fn(); recent = ["C:\\notes\\alpha.md"]; themes = [];
  checks = { menu_focus: true, menu_theme_default: true };
  const options: AppMenuOptions = { onAction: action, getRecent: () => recent, getThemes: () => themes, getChecks: () => checks };
  menu = new AppMenu(host, options);
});
afterEach(() => { menu.destroy(); document.body.replaceChildren(); });

function press(target: Element | Document, key: string, extra: KeyboardEventInit = {}): void {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra }));
}
function visibleButtons(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('.desk-app-menu-panel button'));
}
function find(label: string): HTMLButtonElement {
  const button = visibleButtons().find((b) => b.querySelector(".desk-app-menu-label")?.textContent === label);
  if (!button) throw new Error(`Missing menu item: ${label}`);
  return button;
}

describe("application menu", () => {
  it("opens by Alt shortcut, supports navigation, and restores focus before dispatch", () => {
    let focusDuringAction: Element | null = null;
    action.mockImplementation(() => { focusDuringAction = document.activeElement; });
    press(document, "e", { altKey: true });
    expect(document.querySelectorAll(".desk-app-menu-panel")).toHaveLength(1);
    expect(document.activeElement).toBe(find("撤销"));
    press(document.activeElement!, "ArrowDown");
    expect(document.activeElement).toBe(find("重做"));
    press(document.activeElement!, "Enter");
    expect(action).toHaveBeenCalledWith("menu_redo");
    expect(focusDuringAction).toBe(editor);
    expect(document.querySelector(".desk-app-menu-panel")).toBeNull();
  });

  it("navigates recent submenu and returns to its parent on Escape", () => {
    press(document, "f", { altKey: true });
    const recentButton = find("最近打开"); recentButton.focus();
    press(recentButton, "ArrowRight");
    expect(document.querySelectorAll(".desk-app-menu-panel")).toHaveLength(2);
    expect(document.activeElement).toBe(find("alpha.md"));
    press(document.activeElement!, "Escape");
    expect(document.activeElement).toBe(recentButton);
    expect(document.querySelectorAll(".desk-app-menu-panel")).toHaveLength(1);
    press(recentButton, "Escape");
    expect(document.activeElement).toBe(editor);
  });

  it("loads fresh theme names and checkbox state on open", () => {
    press(document, "t", { altKey: true });
    expect(find("Inklite").getAttribute("aria-checked")).toBe("true");
    expect(find("Academic").getAttribute("aria-checked")).toBe("false");
    expect(visibleButtons().some((button) => button.textContent?.includes("跟随系统"))).toBe(false);
    press(find("Inklite"), "Escape");
    themes = ["night.css", "new.CSS"]; checks = { menu_theme_1: true };
    press(document, "t", { altKey: true });
    press(find("Dark Themes"), "ArrowRight");
    expect(find("night").getAttribute("aria-checked")).toBe("false");
    press(find("night"), "Escape");
    press(find("Light Themes"), "ArrowRight");
    expect(find("new").getAttribute("aria-checked")).toBe("true");
    find("new").click();
    expect(action).toHaveBeenCalledWith("menu_theme_1");
  });

  it("closes on outside pointer without overriding the clicked focus", () => {
    press(document, "v", { altKey: true });
    editor.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    editor.focus();
    expect(document.querySelector(".desk-app-menu-panel")).toBeNull();
    expect(document.activeElement).toBe(editor);
  });

  it("switches top level using arrows and exposes the view checks", () => {
    press(document, "o", { altKey: true });
    press(document.activeElement!, "ArrowRight");
    expect(document.activeElement).toBe(find("文件侧栏"));
    expect(find("专注模式").getAttribute("aria-checked")).toBe("true");
  });

  it("opens the merged layout menu from both shortcuts and applies source mode limitations", () => {
    expect([...host.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["文件", "编辑", "排版", "视图", "主题", "帮助"]);
    press(document, "p", { altKey: true });
    expect(find("加粗")).toBeTruthy();
    find("插入表格…").click();
    expect(action).toHaveBeenCalledWith("menu_table");
    action.mockClear();
    checks.menu_source = true;
    press(document, "o", { altKey: true });
    expect(document.querySelector(".desk-app-menu-panel")?.getAttribute("aria-label")).toBe("排版");
    const math = find("行内公式");
    expect(math.getAttribute("aria-disabled")).toBe("true");
    math.click();
    expect(action).not.toHaveBeenCalled();
  });

  it("keeps Alt menus closed while the menu bar is inert or a modal is open", () => {
    host.inert = true;
    press(document, "p", { altKey: true });
    expect(visibleButtons()).toHaveLength(0);
    host.inert = false;
    const dialog = document.createElement("dialog");
    dialog.setAttribute("open", "");
    document.body.append(dialog);
    press(dialog, "f", { altKey: true });
    expect(visibleButtons()).toHaveLength(0);
  });

  it("clamps popup placement within the viewport", () => {
    const trigger = host.querySelector<HTMLButtonElement>("button")!;
    trigger.getBoundingClientRect = () => ({ left: 4000, right: 4020, top: 4000, bottom: 4020, x: 4000, y: 4000, width: 20, height: 20, toJSON() {} });
    trigger.click();
    const panel = document.querySelector<HTMLElement>(".desk-app-menu-panel")!;
    expect(parseFloat(panel.style.left)).toBeLessThanOrEqual(window.innerWidth - 6);
    expect(parseFloat(panel.style.top)).toBeLessThanOrEqual(window.innerHeight - 6);
  });
  it("keeps an empty submenu keyboard-accessible without dispatching a command", () => {
    recent = [];
    press(document, "f", { altKey: true });
    const recentButton = find("最近打开"); recentButton.focus();
    press(recentButton, "ArrowRight");
    const empty = find("暂无最近文件");
    expect(document.activeElement).toBe(empty);
    expect(empty.getAttribute("aria-disabled")).toBe("true");
    press(empty, " ");
    expect(action).not.toHaveBeenCalled();
    press(empty, "Escape");
    expect(document.activeElement).toBe(recentButton);
  });});
