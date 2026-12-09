import { Extension, InputRule } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';

import { SYMBOL_SHORTCUTS } from '@exocortex/contracts';

/**
 * Short codes in brackets that become a symbol the moment the closing bracket
 * is typed (issue #380): `(/)` ✅, `(x)` ❌ and the rest of
 * `SYMBOL_SHORTCUTS`.
 *
 * An input rule, so it only ever reacts to typing: a paste, an import and
 * every write of an agent keep the brackets. Tiptap's input rules already
 * leave code blocks and inline code alone. A code directly behind a letter or
 * a digit stays too, so `f(x)` is still a function.
 *
 * Strg + Z right after a replacement brings the code back, as Backspace does
 * through Tiptap's own `undoInputRule`. The collaborative history would
 * otherwise take back the whole word typed with it, because it groups
 * keystrokes, so this extension claims `Mod-z` for exactly the one step after
 * its own replacement and hands every other undo on.
 */
export interface SymbolShortcutsOptions {
  /** The reader's setting, read on every match so a change needs no rebuild. */
  enabled: () => boolean;
}

const SYMBOL_OF: ReadonlyMap<string, string> = new Map(
  SYMBOL_SHORTCUTS.map((entry) => [entry.code, entry.symbol]),
);

function escapeForPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/** One of the codes at the end of the typed text, not glued to a word before it. */
export const SYMBOL_SHORTCUT_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${SYMBOL_SHORTCUTS.map((entry) => escapeForPattern(entry.code)).join('|')})$`,
  'u',
);

/** Whether the last change of the document was one of these replacements. */
const justReplacedKey = new PluginKey<boolean>('symbolShortcutJustReplaced');

export const SymbolShortcuts = Extension.create<SymbolShortcutsOptions>({
  name: 'symbolShortcuts',

  // Before the collaborative history's own `Mod-z`, which sits at 1000.
  priority: 1001,

  addOptions() {
    return { enabled: () => true };
  },

  addInputRules() {
    const { enabled } = this.options;
    return [
      new InputRule({
        find: SYMBOL_SHORTCUT_PATTERN,
        handler: ({ state, range, match }) => {
          const symbol = enabled() ? SYMBOL_OF.get(match[0]) : undefined;
          // No step in the transaction: Tiptap leaves the typed bracket alone.
          if (symbol === undefined) return;
          state.tr.insertText(symbol, range.from, range.to).setMeta(justReplacedKey, true);
        },
      }),
    ];
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<boolean>({
        key: justReplacedKey,
        state: {
          init: () => false,
          apply: (tr, value) => {
            if (tr.getMeta(justReplacedKey) === true) return true;
            return tr.docChanged || tr.selectionSet ? false : value;
          },
        },
      }),
    ];
  },

  addKeyboardShortcuts() {
    return {
      'Mod-z': () =>
        justReplacedKey.getState(this.editor.state) === true &&
        this.editor.commands.undoInputRule(),
    };
  },
});
