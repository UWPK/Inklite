import { Plugin } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import type { Node } from "@milkdown/kit/prose/model";
import { $prose } from "@milkdown/kit/utils";
import { isAcademicReferencesHeading } from "../ui/academic-themes";

function decorations(doc: Node): DecorationSet {
  const marks: Decoration[] = [];
  doc.forEach((node, pos) => {
    if (node.type.name === "heading" && isAcademicReferencesHeading(node.textContent)) {
      marks.push(Decoration.node(pos, pos + node.nodeSize, { class: "academic-references" }));
    }
    if (node.type.name === "paragraph" && node.childCount === 1 && node.firstChild?.type.name === "image") {
      marks.push(Decoration.node(pos, pos + node.nodeSize, { class: "academic-image-only" }));
    }
  });
  return DecorationSet.create(doc, marks);
}

export const academicPreview = $prose(() => new Plugin<DecorationSet>({
  state: {
    init: (_, state) => decorations(state.doc),
    apply: (tr, previous) => tr.docChanged ? decorations(tr.doc) : previous,
  },
  props: { decorations(state) { return this.getState(state); } },
}));
