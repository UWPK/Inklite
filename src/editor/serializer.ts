// The ONE markdown ⇄ document converter (CLAUDE.md §3.2). Every conversion in
// Toril — editor load, save, source-mode swap, tests — goes through these two
// functions, so there is exactly one canonical markdown representation and no
// second, diverging code path.
//
// Both wrap Milkdown's own remark-backed pipeline (markdown ⇄ mdast ⇄
// ProseMirror), so we inherit its tested round-trip behavior rather than
// hand-rolling a schema (§11).
import type { Editor } from "@milkdown/kit/core";
import { editorViewCtx, parserCtx, serializerCtx } from "@milkdown/kit/core";
import type { Node } from "@milkdown/kit/prose/model";
import { replaceAll } from "@milkdown/kit/utils";
import { minimizeEscapes } from "./escapes";

/**
 * Serialize the editor's current document to canonical markdown.
 *
 * remark escapes defensively, which turns Obsidian's `[[wikilinks]]`,
 * `![[embeds]]` and `> [!callouts]` into literal text. `minimizeEscapes` takes
 * back every escape whose removal provably parses to the same document.
 *
 * For the whole document, a candidate is accepted if it loads as the **live**
 * document (the ideal, and one parse) or, failing that, as the fully escaped
 * output would — the exact pre-minimization behavior, which differs from the
 * live doc only where remark's round trip is already lossy.
 */
export function docToMarkdown(editor: Editor): string {
  return editor.action((ctx) => serializeMarkdown(ctx.get(editorViewCtx).state.doc, ctx.get(serializerCtx), ctx.get(parserCtx)));
}

/** Serialize only the selected fragment, preserving its block and mark wrappers. */
export function selectionToMarkdown(editor: Editor): string | null {
  return editor.action((ctx) => {
    const { doc, selection } = ctx.get(editorViewCtx).state;
    if (selection.empty) return null;
    return serializeMarkdown(doc.copy(selection.content().content), ctx.get(serializerCtx), ctx.get(parserCtx));
  });
}

function serializeMarkdown(live: Node, serialize: (node: Node) => string, parse: (text: string) => Node): string {
  const escaped = serialize(live);
  let escapedDoc: Node | null = null;
  let lastRef: string | null = null;
  let lastRefDoc: Node | null = null;
  return minimizeEscapes(escaped, (candidate, reference) => {
    const parsed = parse(candidate);
    if (reference === escaped) {
      if (parsed.eq(live)) return true;
      escapedDoc ??= parse(escaped);
      return parsed.eq(escapedDoc);
    }
    // Bisection re-tests a standalone block against the same reference.
    if (reference !== lastRef) {
      lastRef = reference;
      lastRefDoc = parse(reference);
    }
    return lastRefDoc !== null && parsed.eq(lastRefDoc);
  });
}

/** Replace the editor's entire document with the result of parsing `markdown`. */
export function markdownToDoc(editor: Editor, markdown: string): void {
  editor.action(replaceAll(markdown));
}
