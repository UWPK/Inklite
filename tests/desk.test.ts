import { shortcutAction } from "../src/ui/shortcuts";
import { matchQuickEntries } from "../src/ui/quick-open";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SourceMode } from "../src/editor/source-mode";
import { writingStats } from "../src/ui/desk-stats";
import { readPreferences, storePreferences } from "../src/ui/desk-preferences";

afterEach(() => {
  document.body.replaceChildren();
  localStorage.removeItem("markdown-desk-preferences");
});

it("keeps existing Pandoc settings and persists a separate Typst executable path", () => {
  localStorage.setItem("markdown-desk-preferences", JSON.stringify({ pandocPath: "C:/tools/pandoc.exe" }));
  const previous = readPreferences();
  expect(previous.typstPath).toBe("");
  storePreferences({ ...previous, typstPath: "E:/Program Files/Typst/typst.exe" });
  expect(readPreferences()).toMatchObject({
    pandocPath: "C:/tools/pandoc.exe",
    typstPath: "E:/Program Files/Typst/typst.exe",
  });
});

it("recognizes the shifted physical backslash and document shortcuts", () => {
  const action = (key: string, code = "", shiftKey = false) => shortcutAction({ key, code, shiftKey, altKey: false });
  expect(action("|", "Backslash", true)).toBe("menu_toggle_outline");
  expect(action("\\", "Backslash")).toBe("menu_toggle_sidebar");
  expect(action(",")).toBe("menu_preferences");
  expect(action("w")).toBe("menu_close_document");
  expect(action("3")).toBe("heading_3");
});

it("searches quick open by file names before directory matches", () => {
  const first = { name: "报告.md", path: "/archive/报告.md" };
  const second = { name: "摘要.md", path: "/报告/摘要.md" };
  expect(matchQuickEntries([second, first], "报告")).toEqual([first, second]);
  expect(matchQuickEntries([second, first], "archive 报告")).toEqual([first]);
});

describe("source mode", () => {
  it("preserves exact opening text and resets previous document history", () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const changed = vi.fn();
    const source = new SourceMode(parent, changed);
    source.load("* item\r\n\r\n另一行\r\n", true);
    expect(source.read()).toBe("* item\r\n\r\n另一行\r\n");
    expect(changed).not.toHaveBeenCalled();

    source.insert("# Heading\r\n");
    expect(source.read()).toBe("# Heading\r\n* item\r\n\r\n另一行\r\n");
    expect(changed).toHaveBeenCalledOnce();
    source.load("other file", true);
    source.undo(false);
    expect(source.read()).toBe("other file");
    source.destroy();
  });
});

it("counts Han characters, English words and paragraph breaks independently", () => {
  expect(writingStats("中文\n\nHello, don't stop.")).toEqual({
    chinese: 2,
    english: 3,
    characters: 20,
    charactersNoSpaces: 18,
    lines: 2,
    paragraphs: 2,
    total: 5,
  });
});
