import { showDeskDialog } from "./window-titlebar";
export interface QuickEntry { path: string; name: string; }

export function matchQuickEntries(entries: readonly QuickEntry[], query: string): QuickEntry[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const names: QuickEntry[] = [];
  const paths: QuickEntry[] = [];
  for (const entry of entries) {
    if (words.every((word) => entry.name.toLowerCase().includes(word))) names.push(entry);
    else if (words.every((word) => entry.path.toLowerCase().includes(word))) paths.push(entry);
  }
  return names.concat(paths).slice(0, 40);
}

export function installQuickOpen(read: () => QuickEntry[], open: (path: string) => void, browse: () => void): () => void {
  const dialog = document.querySelector<HTMLDialogElement>("#desk-quick-open")!;
  const input = document.querySelector<HTMLInputElement>("#quick-open-input")!;
  const results = document.querySelector<HTMLElement>("#quick-open-results")!;
  let matches: QuickEntry[] = [];
  let active = 0;

  const highlight = () => {
    [...results.querySelectorAll("button")].forEach((item, index) => {
      item.dataset.active = String(index === active);
    });
    results.querySelector("[data-active='true']")?.scrollIntoView({ block: "nearest" });
  };
  const choose = (entry: QuickEntry) => {
    dialog.close();
    open(entry.path);
  };
  const render = () => {
    active = 0;
    matches = matchQuickEntries(read(), input.value);
    results.replaceChildren(...matches.map((entry) => {
      const button = document.createElement("button");
      const name = document.createElement("strong");
      const path = document.createElement("small");
      button.type = "button";
      name.textContent = entry.name;
      path.textContent = entry.path;
      button.append(name, path);
      button.addEventListener("click", () => choose(entry));
      return button;
    }));
    if (!matches.length) {
      const empty = document.createElement("p");
      empty.textContent = input.value ? "没有找到匹配的文件" : "打开文件夹后可搜索其中的文档";
      results.append(empty);
    }
    highlight();
  };
  input.addEventListener("input", render);
  input.addEventListener("keydown", (event) => {
    if (event.isComposing || !matches.length) return;
    if (event.key === "Enter") { event.preventDefault(); choose(matches[active]); }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      active = (active + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
      highlight();
    }
  });
  dialog.querySelector("#quick-open-browse")?.addEventListener("click", () => {
    dialog.close();
    browse();
  });
  dialog.querySelector("form")?.addEventListener("submit", (event) => event.preventDefault());
  return () => {
    showDeskDialog(dialog);
    input.value = "";
    render();
    input.focus();
  };
}
