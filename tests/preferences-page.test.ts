import { afterEach, expect, it, vi } from "vitest";
import { readPreferences } from "../src/ui/desk-preferences";
import { createPreferencesPage } from "../src/ui/preferences-page";

afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); localStorage.removeItem("markdown-desk-preferences"); });

it("reads older settings and rejects invalid new values", () => {
  localStorage.setItem("markdown-desk-preferences", JSON.stringify({ pandocPath: "old", fontSize: -1, autosaveDelay: 999, normalizeSourceCopy: true }));
  expect(readPreferences()).toMatchObject({ pandocPath: "old", fontSize: 16, autosaveDelay: 1.5, editorWidth: 860, documentMode: "windows", sourceCopyMode: "original", preserveSoftBreaks: false });
});

it("applies valid changes immediately without committing unrelated invalid numbers", () => {
  const save = vi.fn();
  const page = createPreferencesPage({ onSave: save, onClose: () => {}, onCheckEnvironment: async () => "", onTestPicGo: async () => "", onOpenThemeDirectory: async () => {} });
  document.body.append(page.element); page.open(readPreferences());
  expect(page.element.querySelector('.preferences-footer')).toBeNull();
  const size = page.element.querySelector<HTMLInputElement>('[name="fontSize"]')!;
  size.value = "2"; size.dispatchEvent(new Event("input", { bubbles: true }));
  expect(save).not.toHaveBeenCalled();
  const mode = page.element.querySelector<HTMLSelectElement>('[name="documentMode"]')!;
  mode.value = "tabs"; mode.dispatchEvent(new Event("change", { bubbles: true }));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ documentMode: "tabs", fontSize: 16 }), "documentMode");
  size.value = "20"; size.dispatchEvent(new Event("input", { bubbles: true }));
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ documentMode: "tabs", fontSize: 20 }), "fontSize");
  expect(page.isOpen()).toBe(true);
});

it("flushes typed paths before checking the environment and when closing", async () => {
  vi.useFakeTimers();
  const trigger = document.createElement("button"); document.body.append(trigger); trigger.focus();
  const save = vi.fn(); const check = vi.fn(async () => "可用"); const close = vi.fn();
  const page = createPreferencesPage({ onSave: save, onClose: close, onCheckEnvironment: check, onTestPicGo: async () => "可用", onOpenThemeDirectory: async () => {} });
  document.body.append(page.element); page.open(readPreferences());
  const path = page.element.querySelector<HTMLInputElement>('[name="pandocPath"]')!; path.value = "C:/draft/pandoc.exe";
  path.dispatchEvent(new Event("input", { bubbles: true }));
  page.element.querySelector<HTMLButtonElement>('[data-action="environment"]')!.click();
  await Promise.resolve();
  expect(check).toHaveBeenCalledWith(expect.objectContaining({ pandocPath: "C:/draft/pandoc.exe" }));
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pandocPath: "C:/draft/pandoc.exe" }), "pandocPath");
  await vi.advanceTimersByTimeAsync(300);
  expect(save).toHaveBeenCalledOnce();
  path.value = "C:/new/pandoc.exe";
  path.dispatchEvent(new Event("input", { bubbles: true }));
  path.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ pandocPath: "C:/new/pandoc.exe" }), "pandocPath");
  expect(page.isOpen()).toBe(false); expect(close).toHaveBeenCalledOnce(); expect(document.activeElement).toBe(trigger);
  await vi.runAllTimersAsync(); expect(save).toHaveBeenCalledTimes(2);
});

it("immediately applies chosen paths and leaves Escape for an open dialog", async () => {
  const save = vi.fn();
  const page = createPreferencesPage({ onSave: save, onClose: () => {}, onCheckEnvironment: async () => "", onTestPicGo: async () => "", onOpenThemeDirectory: async () => {}, onChoosePath: async () => "C:/tools/pandoc.exe" });
  document.body.append(page.element); page.open(readPreferences());
  page.element.querySelector<HTMLButtonElement>('[data-path="pandocPath"]')!.click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ pandocPath: "C:/tools/pandoc.exe" }), "pandocPath"));
  const dialog = document.createElement("dialog"); dialog.setAttribute("open", ""); document.body.append(dialog);
  page.element.querySelector<HTMLInputElement>('input[type="search"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(page.isOpen()).toBe(true); dialog.remove(); page.close();
});

it("persists source line numbers, clipboard mode and soft-break display independently", () => {
  const save = vi.fn();
  const page = createPreferencesPage({
    onSave: save, onClose: () => {}, onCheckEnvironment: async () => "",
    onTestPicGo: async () => "", onOpenThemeDirectory: async () => {},
  });
  document.body.append(page.element);
  page.open(readPreferences());
  const numbers = page.element.querySelector<HTMLInputElement>('[name="sourceLineNumbers"]')!;
  const copyMode = page.element.querySelector<HTMLSelectElement>('[name="sourceCopyMode"]')!;
  const softBreaks = page.element.querySelector<HTMLInputElement>('[name="preserveSoftBreaks"]')!;
  expect(numbers.checked).toBe(false);
  expect(copyMode.value).toBe("original");
  expect(softBreaks.checked).toBe(false);
  numbers.click();
  copyMode.value = "compact";
  copyMode.dispatchEvent(new Event("change", { bubbles: true }));
  softBreaks.click();
  expect(save.mock.calls).toEqual([
    [expect.objectContaining({ sourceLineNumbers: true, sourceCopyMode: "original", preserveSoftBreaks: false }), "sourceLineNumbers"],
    [expect.objectContaining({ sourceLineNumbers: true, sourceCopyMode: "compact", preserveSoftBreaks: false }), "sourceCopyMode"],
    [expect.objectContaining({ sourceLineNumbers: true, sourceCopyMode: "compact", preserveSoftBreaks: true }), "preserveSoftBreaks"],
  ]);
  page.close();
});

it("chooses and clears independent light and dark wallpapers", async () => {
  const choose = vi.fn(async () => "背景图片已应用");
  const clear = vi.fn(async () => "已恢复默认背景");
  const page = createPreferencesPage({
    onSave: () => {}, onClose: () => {}, onCheckEnvironment: async () => "",
    onTestPicGo: async () => "", onOpenThemeDirectory: async () => {},
    onChooseBackground: choose, onClearBackground: clear,
  });
  document.body.append(page.element);
  page.open(readPreferences());
  page.element.querySelector<HTMLButtonElement>('nav [data-category="外观"]')!.click();
  page.element.querySelector<HTMLButtonElement>('[data-background-controls="light"] [data-action="choose-background"]')!.click();
  const result = page.element.querySelector('[role="status"]')!;
  await vi.waitFor(() => expect(result.textContent).toBe("背景图片已应用"));
  page.element.querySelector<HTMLButtonElement>('[data-background-controls="dark"] [data-action="clear-background"]')!.click();
  await vi.waitFor(() => expect(result.textContent).toBe("已恢复默认背景"));
  expect(choose.mock.calls).toEqual([["light"]]);
  expect(clear.mock.calls).toEqual([["dark"]]);
  page.close();
});

it("filters categories", () => {
  const page = createPreferencesPage({ onSave: () => {}, onClose: () => {}, onCheckEnvironment: async () => "", onTestPicGo: async () => "", onOpenThemeDirectory: async () => {} });
  document.body.append(page.element); page.open(readPreferences());
  const search = page.element.querySelector<HTMLInputElement>('input[type="search"]')!;
  search.value = "PicGo"; search.dispatchEvent(new Event("input", { bubbles: true }));
  expect(page.element.querySelector<HTMLElement>('section[data-category="图像"]')!.hidden).toBe(false);
  expect(page.element.querySelector<HTMLElement>('section[data-category="文件"]')!.hidden).toBe(true);
  page.close();
});

it("persists a custom interface font and restores the default on clearing it", () => {
  const save = vi.fn();
  const page = createPreferencesPage({
    onSave: save, onClose: () => {}, onCheckEnvironment: async () => "",
    onTestPicGo: async () => "", onOpenThemeDirectory: async () => {},
  });
  document.body.append(page.element);
  page.open(readPreferences());
  const font = page.element.querySelector<HTMLInputElement>('[name="fontFamily"]')!;
  expect(font.value).toBe("");
  font.value = "  LXGW Neo ZhiSong  ";
  font.dispatchEvent(new Event("change", { bubbles: true }));
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ fontFamily: "LXGW Neo ZhiSong" }), "fontFamily");
  font.value = "";
  font.dispatchEvent(new Event("change", { bubbles: true }));
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ fontFamily: "" }), "fontFamily");
});

it("opens directly on the requested category and returns to Files for the general entry", () => {
  const page = createPreferencesPage({
    onSave: () => {}, onClose: () => {}, onCheckEnvironment: async () => "",
    onTestPicGo: async () => "", onOpenThemeDirectory: async () => {},
  });
  document.body.append(page.element);
  page.open(readPreferences(), "图像");
  expect(page.element.querySelector('nav [aria-current="page"]')?.textContent).toBe("图像");
  expect(page.element.querySelector<HTMLElement>('section[data-category="文件"]')?.hidden).toBe(true);
  page.close();
  page.open(readPreferences());
  expect(page.element.querySelector('nav [aria-current="page"]')?.textContent).toBe("文件");
  page.close();
});

it("edits academic PDF margins in centimeters and rejects values that consume the page", () => {
  const save = vi.fn();
  const page = createPreferencesPage({
    onSave: save, onClose: () => {}, onCheckEnvironment: async () => "",
    onTestPicGo: async () => "", onOpenThemeDirectory: async () => {},
  });
  document.body.append(page.element);
  page.open(readPreferences(), "导出");
  const left = page.element.querySelector<HTMLInputElement>('[name="academicMarginLeft"]')!;
  const top = page.element.querySelector<HTMLInputElement>('[name="academicMarginTop"]')!;
  expect(left.value).toBe("3.18");
  expect(top.value).toBe("2.54");
  left.value = "19";
  left.dispatchEvent(new Event("change", { bubbles: true }));
  expect(left.value).toBe("3.18");
  expect(page.element.textContent).toContain("已恢复上次保存的值");
  expect(save).not.toHaveBeenCalled();
  left.value = "1.27";
  left.dispatchEvent(new Event("change", { bubbles: true }));
  expect(left.validity.valid).toBe(true);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ academicMarginLeft: 36, academicMarginRight: 90 }), "academicMarginLeft");
  left.value = "3.18";
  left.dispatchEvent(new Event("change", { bubbles: true }));
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ academicMarginLeft: 90 }), "academicMarginLeft");
  page.close();
});

it("keeps stored academic margins across reloads and discards impossible combinations", () => {
  localStorage.setItem("markdown-desk-preferences", JSON.stringify({ academicMarginTop: 54, academicMarginLeft: 36 }));
  expect(readPreferences()).toMatchObject({ academicMarginTop: 54, academicMarginBottom: 72, academicMarginLeft: 36, academicMarginRight: 90 });
  localStorage.setItem("markdown-desk-preferences", JSON.stringify({ academicMarginLeft: 500, academicMarginRight: 500 }));
  expect(readPreferences()).toMatchObject({ academicMarginLeft: 90, academicMarginRight: 90 });
});
