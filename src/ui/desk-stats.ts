// Word counts East Asian characters and common full-width punctuation one by one;
// other contiguous non-space runs count as words, including numbers and symbols.
const eastAsian = /(?![\uff61-\uffef])[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3001-\u303f\uff01-\uff60\u2018\u2019\u201c\u201d\u2026\u00b7\u20ac\u2190-\u2193\u24d0-\u24e9]/gu;

export function writingStats(text: string, paragraphs?: number, lines?: number, wordText = text) {
  const textWithoutCellBreaks = wordText.replace(/\u001f/g, "");
  const chinese = wordText.match(eastAsian)?.length ?? 0;
  const english = wordText.replace(/\u001f/g, " ").replace(eastAsian, " ").replace(/[\u2013\u2014\u2022]/gu, " ").match(/\S+/gu)?.length ?? 0;
  return {
    characters: [...textWithoutCellBreaks.replace(/[\r\n]/g, "")].length,
    charactersNoSpaces: [...textWithoutCellBreaks.replace(/\s/gu, "")].length,
    chinese,
    english,
    total: chinese + english,
    lines: lines ?? wordText.split(/\r\n|\r|\n/).filter((line) => line.replace(/\u001f/g, "").trim()).length,
    paragraphs: paragraphs ?? (wordText.trim() ? wordText.trim().split(/\r?\n[\t ]*\r?\n/).length : 0),
  };
}

export interface DeskStatsInput {
  /** Document text, used when rendered text is unavailable. */
  text: string;
  paragraphs?: number;
  lines?: number;
  /** Rendered document text for counts; omitted means use text. */
  wordText?: string;
}
export class DeskStats {
  private timer: number | undefined;
  private idle: number | undefined;
  private readonly details = document.querySelector<HTMLElement>("#writing-stats");
  private readonly summary = document.querySelector<HTMLButtonElement>("#docstats");
  private readonly popup = document.querySelector<HTMLElement>("#docstats-popup");

  constructor(private readonly read: () => DeskStatsInput) {
    const show = (open: boolean) => {
      this.details?.toggleAttribute("data-open", open);
      this.summary?.setAttribute("aria-expanded", String(open));
      if (open) this.render();
    };
    this.summary?.addEventListener("click", () => show(!this.details?.hasAttribute("data-open")));
    this.summary?.addEventListener("keydown", (event) => {
      if (event.key === "Escape") show(false);
    });
    this.details?.addEventListener("pointerenter", () => this.render());
    document.addEventListener("pointerdown", (event) => {
      if (event.target instanceof Node && !this.details?.contains(event.target)) show(false);
    });
  }

  refresh(): void {
    if (this.timer !== undefined || this.idle !== undefined) return;
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      if (window.requestIdleCallback) {
        this.idle = window.requestIdleCallback(() => {
          this.idle = undefined;
          this.render();
        }, { timeout: 750 });
      } else {
        this.render();
      }
    }, 300);
  }

  private render(): void {
    if (!this.summary || !this.popup) return;
    const { text, paragraphs, lines, wordText } = this.read();
    const stats = writingStats(text, paragraphs, lines, wordText);
    this.summary.textContent = `${stats.total.toLocaleString("zh-CN")} 字`;
    const values: [string, number | string][] = [
      ["字数", stats.total],
      ["字符数（不含空格）", stats.charactersNoSpaces],
      ["字符数（含空格）", stats.characters],
      ["中文字符", (wordText ?? text).match(/\p{Script=Han}/gu)?.length ?? 0],
      ["英文字符", (wordText ?? text).match(/\p{Script=Latin}/gu)?.length ?? 0],
      ["非空文本行", stats.lines],
      ["非空段落", stats.paragraphs],
    ];
    this.popup.replaceChildren(...values.flatMap(([key, value]) => {
      const label = document.createElement("dt");
      const entry = document.createElement("dd");
      label.textContent = key;
      if (key.startsWith("字符数")) label.title = "统计正文，不含换行符";
      if (key === "中文字符") label.title = "按汉字计数";
      if (key === "英文字符") label.title = "按拉丁字母计数，含全角和带重音字母";
      entry.textContent = typeof value === "number" ? value.toLocaleString("zh-CN") : value;
      return [label, entry];
    }));
  }
}
