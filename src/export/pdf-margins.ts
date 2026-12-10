export const a4 = { width: 595.32, height: 841.92 };
export const wordMargins = { top: 72, right: 90, bottom: 72, left: 90 };
export type PdfMargins = typeof wordMargins;

export function marginToCm(points: number): string {
  return (Math.round(points * 254 / 72) / 100).toFixed(2);
}

export function cmToMargin(cm: string, defaultPoints: number): number {
  // Preserve Word's rounded display of the original 90 pt side margins.
  return Number(cm) === Number(marginToCm(defaultPoints)) ? defaultPoints : Number(cm) * 72 / 2.54;
}

export function validPdfMargins({ top, right, bottom, left }: PdfMargins): boolean {
  return [top, right, bottom, left].every((margin) => Number.isFinite(margin) && margin >= 0)
    && left + right < a4.width && top + bottom < a4.height;
}
