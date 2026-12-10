import { editorViewCtx, type Editor } from "@milkdown/kit/core";
import { Plugin, PluginKey, Selection } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";

interface ImageDocument { path: string | null; epoch: number }
interface ImageHooks {
  document: () => ImageDocument;
  saveBytes: (bytes: Uint8Array, path: string) => Promise<string>;
  resolve: (path: string, src: string) => Promise<string>;
  upload: (path: string, src: string) => Promise<string> | null;
  report: (message: string) => void;
}

const imagePositions = new PluginKey<DecorationSet>("desk-image-positions");
type Marker = { add?: Decoration; remove?: object };

function markerPosition(view: EditorView, token: object): Decoration | undefined {
  return imagePositions.getState(view.state)?.find(undefined, undefined, (spec) => spec.token === token)[0];
}

export function deskImages(hooks: ImageHooks) {
  const previews = new Set<() => void>();
  const insert = async (view: EditorView, save: (path: string) => Promise<string>, position = view.state.selection.from) => {
    const original = hooks.document();
    if (!original.path) {
      hooks.report("请先保存文档，再插入图片");
      return;
    }
    const token = {};
    const anchor = Selection.near(view.state.doc.resolve(position)).from;
    const placeholder = Decoration.widget(anchor, () => {
      const el = document.createElement("span");
      el.hidden = true;
      return el;
    }, { token });
    view.dispatch(view.state.tr.setMeta(imagePositions, { add: placeholder } satisfies Marker));
    try {
      const relative = await save(original.path);
      const marker = markerPosition(view, token);
      if (!marker || hooks.document().epoch !== original.epoch) return;
      const image = view.state.schema.nodes.image.create({ src: relative, alt: "" });
      const tr = view.state.tr.insert(marker.from, image).setMeta(imagePositions, { remove: token } satisfies Marker);
      const start = tr.mapping.map(marker.from, -1);
      if (tr.doc.nodeAt(start)?.type !== image.type) {
        view.dispatch(tr);
        return;
      }
      const upload = hooks.upload(original.path, relative);
      if (upload) {
        tr.setMeta(imagePositions, { add: Decoration.node(start, start + image.nodeSize, { class: "desk-image-uploading" }, { token }), remove: token });
      }
      view.dispatch(tr);
      if (!upload) return;
      const remote = await upload;
      const anchor = markerPosition(view, token);
      if (!anchor || hooks.document().epoch !== original.epoch) return;
      const current = view.state.doc.nodeAt(anchor.from);
      if (current?.type !== image.type || current.attrs.src !== relative) return;
      view.dispatch(view.state.tr
        .setNodeMarkup(anchor.from, undefined, { ...current.attrs, src: remote })
        .setMeta("addToHistory", false));
    } catch (error) {
      hooks.report(`图片处理失败：${String(error)}`);
    } finally {
      if (!view.isDestroyed && markerPosition(view, token)) view.dispatch(view.state.tr.setMeta(imagePositions, { remove: token } satisfies Marker));
    }
  };

  const extension = $prose(() => new Plugin<DecorationSet>({
    key: imagePositions,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, previous) {
        let current = previous.map(tr.mapping, tr.doc);
        const meta = tr.getMeta(imagePositions) as Marker | undefined;
        if (meta?.remove) current = current.remove(current.find(undefined, undefined, (spec) => spec.token === meta.remove));
        return meta?.add ? current.add(tr.doc, [meta.add]) : current;
      },
    },
    props: {
      decorations: (state) => imagePositions.getState(state),
      nodeViews: {
        image(node) {
          const dom = document.createElement("img");
          let revision = 0;
          let current = node;
          const render = () => {
            const { src, alt, title } = current.attrs;
            const request = ++revision;
            dom.alt = alt ?? "";
            dom.title = title ?? "";
            dom.decoding = "async";
            if (/^https?:\/\//i.test(src) || /^data:image\/(?:png|jpeg|gif|webp|bmp|svg\+xml);base64,/i.test(src)) {
              dom.src = src;
              return;
            }
            dom.removeAttribute("src");
            const path = hooks.document().path;
            if (path && src) {
              void hooks.resolve(path, src).then((url) => {
                if (revision === request) dom.src = url;
              }).catch(() => {});
            }
          };
          previews.add(render);
          render();
          return {
            dom,
            update(next) {
              if (next.type !== node.type) return false;
              if (next === current) return true;
              current = next;
              render();
              return true;
            },
            ignoreMutation: () => true,
            destroy() { revision++; previews.delete(render); },
          };
        },
      },
      handlePaste(view, event) {
        const file = Array.from(event.clipboardData?.files ?? []).find((item) => item.type.startsWith("image/"));
        if (!file) return false;
        void insert(view, async (path) => hooks.saveBytes(new Uint8Array(await file.arrayBuffer()), path));
        return true;
      },
      handleDOMEvents: {
        drop(view, event) {
          const file = Array.from(event.dataTransfer?.files ?? []).find((item) => item.type.startsWith("image/"));
          if (!file) return false;
          event.preventDefault();
          const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
          void insert(view, async (path) => hooks.saveBytes(new Uint8Array(await file.arrayBuffer()), path), position);
          return true;
        },
      },
    },
  }));

  return {
    extension,
    refresh() { previews.forEach((render) => render()); },
    insert(editor: Editor, save: (path: string) => Promise<string>, point?: { left: number; top: number }) {
      return editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        return insert(view, save, point ? view.posAtCoords(point)?.pos : undefined);
      });
    },
  };
}
