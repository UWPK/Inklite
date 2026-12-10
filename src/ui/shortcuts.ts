export function shortcutAction(event: Pick<KeyboardEvent, "key" | "code" | "altKey" | "shiftKey">): string | null {
  const key = event.key.toLowerCase();
  if (event.code === "Backslash" || key === "\\" || key === "|") {
    return event.shiftKey ? "menu_toggle_outline" : "menu_toggle_sidebar";
  }
  if (!event.altKey && !event.shiftKey && /^[1-6]$/.test(key)) return `heading_${key}`;
  switch (key) {
    case "f8": return "menu_focus";
    case "f9": return "menu_typewriter";
    case "s": return event.altKey ? "menu_save_all" : event.shiftKey ? "menu_save_as" : "menu_save";
    case "o": return event.shiftKey ? "menu_open_folder" : "menu_open";
    case "n": return "menu_new";
    case "p": return "menu_quick_open";
    case "w": return "menu_close_document";
    case "f": return "menu_find";
    case "c": return event.shiftKey && !event.altKey ? "menu_copy_markdown" : null;
    case ",": return "menu_preferences";
    case "/": return "menu_source";
    case "e": return "menu_export_html";
    case "z": return event.shiftKey ? "menu_redo" : "menu_undo";
    case "y": return "menu_redo";
    case "b": return "mark_bold";
    case "i": return "mark_italic";
    case "+": case "=": case "add": return "menu_zoom_in";
    case "-": case "_": case "subtract": return "menu_zoom_out";
    case "0": return "menu_zoom_reset";
    default: return null;
  }
}
