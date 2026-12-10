// Formatting toolbar for the edit pane (CLAUDE.md §6, §8 Phase 3).
//
// THE RULE (§3.2): every button drives a Milkdown/ProseMirror command via the
// editor's `callCommand` (or, for the few things without a command, a plain
// ProseMirror transaction). A button NEVER inserts raw markdown characters as
// text. That keeps the document in one canonical form and routes every change
// through serializer.ts like any other edit — no second conversion path. The
// `tests/toolbar.test.ts` gate asserts exactly this: applying a format via a
// command yields the same canonical markdown as typing the syntax, and the
// document never contains the literal syntax characters as text.
//
// Coverage (the MarkText menu + Markdown Guide cheat sheet, restricted to what
// round-trips losslessly today): headings H1–H6 + paragraph, bold, italic,
// strikethrough, inline code, bullet/ordered/task lists, blockquote, fenced
// code block, horizontal rule, link, image, table, emoji, clear-formatting.
//
// Deliberately NOT here (would inject non-portable syntax — same policy as the
// deferred math plugin, §2/§8):
//   • underline — no markdown form (MarkText emits raw <u>); breaks plain-.md.
//   • front matter — not yet lossless (§0); there is no front-matter plugin
//     loaded, so a button could only insert raw `---` text. Add it once front
//     matter round-trips (its fixtures land in roundtrip.test.ts then).
//   • footnote, heading id, definition list, highlight, sub/superscript, math —
//     deferred until a healthy plugin + lossless round-trip exist (§8).
import type { Editor } from "@milkdown/kit/core";
import { editorViewCtx } from "@milkdown/kit/core";
import { callCommand } from "@milkdown/kit/utils";
import type { $Command } from "@milkdown/kit/utils";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import type { EditorState } from "@milkdown/kit/prose/state";
import { lift } from "@milkdown/kit/prose/commands";
import {
  createCodeBlockCommand,
  insertHrCommand,
  insertImageCommand,
  liftListItemCommand,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  toggleLinkCommand,
  toggleStrongCommand,
  turnIntoTextCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInHeadingCommand,
  wrapInOrderedListCommand,
} from "@milkdown/kit/preset/commonmark";
import { insertTableCommand, toggleStrikethroughCommand } from "@milkdown/kit/preset/gfm";

// ---- Command layer (pure, no DOM) ------------------------------------------
// Each function takes the editor and runs a Milkdown command or a ProseMirror
// transaction. Exported so the gate test can exercise them without the DOM.

/** Run a Milkdown command through `callCommand` — the canonical edit path. */
function run<T>(editor: Editor, command: $Command<T>, payload?: T): void {
  editor.action(callCommand(command.key, payload));
}

export interface LinkPayload {
  href: string;
  title?: string;
}
export interface ImagePayload {
  src: string;
  alt?: string;
  title?: string;
}

/** Find the innermost `list_item` enclosing the selection head, if any. */
function findListItem(state: EditorState): { node: ProseNode; pos: number } | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type.name === "list_item") return { node, pos: $from.before(d) };
  }
  return null;
}

/**
 * Toggle the current line between a plain list item and an unchecked task item.
 * GFM task lists have no dedicated command — they are a `checked` attribute on
 * `list_item` (null = plain, false = unchecked, true = done). We first ensure a
 * list context via `wrapInBulletListCommand`, then flip the attribute through a
 * transaction. No raw `- [ ]` text is ever inserted (§3.2).
 */
function toggleTaskList(editor: Editor): void {
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    if (!findListItem(view.state)) {
      callCommand(wrapInBulletListCommand.key)(ctx); // wrap the paragraph first
    }
    const found = findListItem(view.state);
    if (!found) return;
    const next = found.node.attrs.checked == null ? false : null;
    const { state } = view;
    view.dispatch(state.tr.setNodeMarkup(found.pos, undefined, { ...found.node.attrs, checked: next }));
  });
}

/** The innermost list around the caret, and the item of it the caret is in. */
function findList(
  state: EditorState,
): { list: ProseNode; listPos: number; item: ProseNode; itemPos: number } | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 1; d--) {
    if ($from.node(d).type.name !== "list_item") continue;
    return {
      list: $from.node(d - 1),
      listPos: $from.before(d - 1),
      item: $from.node(d),
      itemPos: $from.before(d),
    };
  }
  return null;
}

type ListKind = "bullet_list" | "ordered_list";

/**
 * The Bullet and Numbered buttons. They used to only *wrap* — inside an
 * existing list they did nothing at all, so there was no way to turn a numbered
 * list into bullets, a task back into a plain item, or a list item back into a
 * paragraph, short of retyping. Now, like every other editor:
 *
 * - not in a list          → wrap the paragraph in one (unchanged)
 * - in the other kind      → convert the whole list
 * - in a task item, Bullet → make it a plain bullet
 * - in the same kind       → lift the item out to a paragraph
 */
function toggleList(editor: Editor, kind: ListKind): void {
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const found = findList(view.state);
    if (!found) {
      callCommand(kind === "bullet_list" ? wrapInBulletListCommand.key : wrapInOrderedListCommand.key)(ctx);
      return;
    }
    const { state } = view;
    if (found.list.type.name === kind) {
      if (kind === "bullet_list" && found.item.attrs.checked != null) {
        view.dispatch(
          state.tr.setNodeMarkup(found.itemPos, undefined, { ...found.item.attrs, checked: null }),
        );
      } else {
        callCommand(liftListItemCommand.key)(ctx);
      }
      return;
    }
    // Convert: the list node *and* every item's own listType/label. Milkdown's
    // list-order sync turns a bullet list whose first item still says
    // "ordered" straight back into a numbered one, so the items must agree.
    const ordered = kind === "ordered_list";
    let tr = state.tr.setNodeMarkup(found.listPos, state.schema.nodes[kind], {
      ...found.list.attrs,
      ...(ordered ? { order: 1 } : {}),
    });
    found.list.forEach((child, offset) => {
      if (child.type.name !== "list_item") return;
      tr = tr.setNodeMarkup(found.listPos + 1 + offset, undefined, {
        ...child.attrs,
        listType: ordered ? "ordered" : "bullet",
        label: ordered ? child.attrs.label : "•",
      });
    });
    view.dispatch(tr);
  });
}

/** Blockquote button: wrap, or — inside a quote already — unwrap. */
function toggleBlockquote(editor: Editor): void {
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const { $from } = view.state.selection;
    for (let d = $from.depth; d > 0; d--) {
      if ($from.node(d).type.name === "blockquote") {
        lift(view.state, view.dispatch);
        return;
      }
    }
    callCommand(wrapInBlockquoteCommand.key)(ctx);
  });
}

/**
 * Strip every inline mark (bold/italic/strike/code/link) from the selection.
 * Block type is left alone — use the heading control's "Paragraph" entry to
 * clear block formatting. Operates on the document via a transaction.
 */
function clearFormatting(editor: Editor): void {
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const { state } = view;
    const { from, to, empty } = state.selection;
    if (empty) return;
    view.dispatch(state.tr.removeMark(from, to)); // null mark = remove all
  });
}

/**
 * Insert a unicode emoji character at the caret. The canonical form of an emoji
 * is the unicode codepoint itself (the round-trip gate authors `🚀`, and
 * `:shortcode:` normalizes to it), so inserting the character — exactly what
 * typing the emoji on a keyboard produces — is lossless and idempotent. We
 * insert the char, not the `:shortcode:` text, precisely to stay canonical.
 */
function insertEmoji(editor: Editor, emoji: string): void {
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    view.dispatch(view.state.tr.insertText(emoji).scrollIntoView());
  });
}

/** The full command surface, keyed by action id. Used by the UI and the gate. */
export const editorCommands = {
  heading: (editor: Editor, level: number) => run(editor, wrapInHeadingCommand, level),
  paragraph: (editor: Editor) => run(editor, turnIntoTextCommand),
  bold: (editor: Editor) => run(editor, toggleStrongCommand),
  italic: (editor: Editor) => run(editor, toggleEmphasisCommand),
  strikethrough: (editor: Editor) => run(editor, toggleStrikethroughCommand),
  inlineCode: (editor: Editor) => run(editor, toggleInlineCodeCommand),
  bulletList: (editor: Editor) => toggleList(editor, "bullet_list"),
  orderedList: (editor: Editor) => toggleList(editor, "ordered_list"),
  taskList: toggleTaskList,
  blockquote: toggleBlockquote,
  codeBlock: (editor: Editor) => run(editor, createCodeBlockCommand),
  hr: (editor: Editor) => run(editor, insertHrCommand),
  table: (editor: Editor) => run(editor, insertTableCommand),
  link: (editor: Editor, payload: LinkPayload) => run(editor, toggleLinkCommand, payload),
  image: (editor: Editor, payload: ImagePayload) => run(editor, insertImageCommand, payload),
  emoji: insertEmoji,
  clearFormatting,
} as const;

// ---- Active-state inspection -----------------------------------------------

export interface ActiveState {
  /** Mark schema names active across the selection (strong/emphasis/…). */
  marks: Set<string>;
  /** Heading level 1–6 if the selection's block is a heading, else null. */
  headingLevel: number | null;
  inBulletList: boolean;
  inOrderedList: boolean;
  /** The enclosing list item is a (checked or unchecked) task. */
  isTask: boolean;
}

function isMarkActive(state: EditorState, markName: string): boolean {
  const type = state.schema.marks[markName];
  if (!type) return false;
  const { from, $from, to, empty } = state.selection;
  if (empty) return Boolean(type.isInSet(state.storedMarks ?? $from.marks()));
  return state.doc.rangeHasMark(from, to, type);
}

/** Read which formats are active at the current selection, for button styling. */
export function activeState(editor: Editor): ActiveState {
  let result: ActiveState = {
    marks: new Set(),
    headingLevel: null,
    inBulletList: false,
    inOrderedList: false,
    isTask: false,
  };
  editor.action((ctx) => {
    const { state } = ctx.get(editorViewCtx);
    const marks = new Set<string>();
    for (const name of ["strong", "emphasis", "inlineCode", "strike_through", "link"]) {
      if (isMarkActive(state, name)) marks.add(name);
    }
    const { $from } = state.selection;
    let headingLevel: number | null = null;
    let inBulletList = false;
    let inOrderedList = false;
    let isTask = false;
    for (let d = $from.depth; d > 0; d--) {
      const node = $from.node(d);
      switch (node.type.name) {
        case "heading":
          headingLevel = typeof node.attrs.level === "number" ? node.attrs.level : null;
          break;
        case "bullet_list":
          inBulletList = true;
          break;
        case "ordered_list":
          inOrderedList = true;
          break;
        case "list_item":
          if (node.attrs.checked != null) isTask = true;
          break;
      }
    }
    result = { marks, headingLevel, inBulletList, inOrderedList, isTask };
  });
  return result;
}
