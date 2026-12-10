import { scrollCentering } from "./scroll-centering";
import { Plugin } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";

export const writingModes = $prose(() => new Plugin({
  props: {
    decorations(state) {
      const { $head } = state.selection;
      if (!document.body.classList.contains("desk-focus") || !$head.depth) return null;
      const start = $head.before(1);
      return DecorationSet.create(state.doc, [
        Decoration.node(start, start + $head.node(1).nodeSize, { class: "desk-current-block" }),
      ]);
    },
  },
  view() {
    let frame = 0;
    const center = scrollCentering();
    return {
      update(current, previous) {
        if (current.state.selection.eq(previous.selection) || !document.body.classList.contains("desk-typewriter")) return;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          if (!current.hasFocus() || current.composing) return;
          const scroller = current.dom.closest<HTMLElement>("#editor");
          if (!scroller) return;
          const caret = current.coordsAtPos(current.state.selection.head);
          const box = scroller.getBoundingClientRect();
          center.target(scroller, caret.top - box.top - box.height / 2);
        });
      },
      destroy() { cancelAnimationFrame(frame); center.cancel(); },
    };
  },
}));
