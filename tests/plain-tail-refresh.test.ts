import { expect, it } from "vitest";
import { Editor, defaultValueCtx, editorViewCtx, parserCtx, rootCtx } from "@milkdown/kit/core";
import { commonmark } from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import { Fragment, Slice } from "@milkdown/kit/prose/model";
import { plainTailRefresh } from "../src/editor/plain-tail-refresh";

it("matches the full Markdown parser for eligible terminal paragraph updates", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const editor = await Editor.make().config((ctx) => {
    ctx.set(rootCtx, root);
    ctx.set(defaultValueCtx, "");
  }).use(commonmark).use(gfm).create();
  try {
    editor.action((ctx) => {
      const parse = ctx.get(parserCtx);
      const schema = ctx.get(editorViewCtx).state.schema;
      for (const [before, after] of [
        ["# title\n\nQA-1", "# title\n\nQA-1-2"],
        ["中文段落\n", "中文段落\n\n新内容 123\n"],
        ["标题\r\n\r\n你好。", "标题\r\n\r\n你好，世界！\r\n\r\n新段落（测试）。\r\n"],
        ["- a\n- b\n\nQA-1", "- a\n- b\n\nQA-2\n\nNext-2"],
        ["```\ncode\n```\n\nEnd", "```\ncode\n```\n\nEnded"],
      ]) {
        const doc = parse(before)!;
        const tail = plainTailRefresh(before, after, doc);
        expect(tail).not.toBeNull();
        const nodes = tail!.map((text) => schema.nodes.paragraph.create(null, schema.text(text)));
        const start = doc.content.size - doc.lastChild!.nodeSize;
        const updated = doc.replace(start, doc.content.size, new (doc.slice(0, 0).constructor as typeof import("@milkdown/kit/prose/model").Slice)(
          importFragment(nodes), 0, 0,
        ));
        expect(updated.eq(parse(after)!)).toBe(true);
      }
    });
  } finally {
    await editor.destroy();
    root.remove();
  }
});

import { Fragment, Slice } from "@milkdown/kit/prose/model";
function importFragment(nodes: import("@milkdown/kit/prose/model").Node[]) {
  return Fragment.fromArray(nodes);
}

it("rejects Markdown constructs and ambiguous boundaries", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const editor = await Editor.make().config((ctx) => {
    ctx.set(rootCtx, root);
    ctx.set(defaultValueCtx, "");
  }).use(commonmark).use(gfm).create();
  try {
    editor.action((ctx) => {
      const parse = ctx.get(parserCtx);
      for (const [before, after] of [
        ["Hello", "Hello\n---"], ["Hello", "Hello\n\n- list"],
        ["Hello", "Hello **bold**"], ["Hello", "Hello\n\n[ref]: x"],
        ["Hello", "Hello\n\n    code"], ["Hello", "Hello\n\n```"],
        ["- nested", "- nested more"], ["```\ninside", "```\ninside more"],
        ["*marked*", "*marked* more"], ["Hello\r", "Hello\rmore"],
        ["Hello", "Hello  \n"], ["A\nB", "A\nB more"], ["Hello", "Hello\n\nnext\n\nthird"],
        ["Hello", "Hello\n\n# title"], ["Hello", "Hello\n\n> quote"],
      ]) expect(plainTailRefresh(before, after, parse(before)!)).toBeNull();
    });
  } finally {
    await editor.destroy();
    root.remove();
  }
});
