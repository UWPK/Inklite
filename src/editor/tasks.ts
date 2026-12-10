import { $prose } from "@milkdown/kit/utils";
import { Plugin } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";

/** A real checkbox edits the list item's checked attribute, not its text. */
export const taskCheckboxes = $prose(() => new Plugin({
  props: {
    decorations(state) {
      const widgets: Decoration[] = [];
      state.doc.descendants((node, pos) => {
        if (node.type.name !== "list_item" || node.attrs.checked == null) return;
        widgets.push(Decoration.widget(pos + 1, (view, getPos) => {
          const checkbox = document.createElement("input");
          checkbox.type = "checkbox";
          checkbox.className = "desk-task-checkbox";
          checkbox.checked = Boolean(node.attrs.checked);
          checkbox.setAttribute("aria-label", checkbox.checked ? "标记为未完成" : "标记为已完成");
          checkbox.addEventListener("change", () => {
            const at = getPos();
            if (at === undefined) return;
            const itemPos = at - 1;
            const item = view.state.doc.nodeAt(itemPos);
            if (item?.type.name !== "list_item" || item.attrs.checked == null) return;
            const focused = document.activeElement === checkbox;
            view.dispatch(view.state.tr.setNodeMarkup(itemPos, undefined, { ...item.attrs, checked: checkbox.checked }));
            if (focused) (view.nodeDOM(itemPos) as HTMLElement | null)?.querySelector<HTMLInputElement>(".desk-task-checkbox")?.focus();
          });
          return checkbox;
        }, { key: `task-${pos}-${node.attrs.checked}`, stopEvent: () => true }));
      });
      return DecorationSet.create(state.doc, widgets);
    },
  },
}));
