import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { type EditorView } from '@tiptap/pm/view';

/**
 * The browser's spell check on the page's text (issue #294).
 *
 * eXocortex checks nothing itself: the editable element carries `spellcheck`
 * and `lang`, and the browser underlines with its own dictionary and offers
 * suggestions in its context menu. Both come from the reader's preference,
 * fed in through `setEditorSpellcheck` as a meta transaction, so changing the
 * setting never rebuilds the running editor.
 */
interface SpellcheckState {
  enabled: boolean;
  /** `null` until the preference is known: the element inherits `<html lang>`. */
  lang: string | null;
}

export interface SpellcheckOptions {
  /**
   * The setting as it stands when the editor is built, so the editable element
   * carries both attributes from its first frame rather than only after
   * `SpellcheckSync` has run (issue #364). Read once, lazily: a later change
   * arrives through `setEditorSpellcheck`, never by rebuilding the editor.
   */
  initial: () => SpellcheckState;
}

export const spellcheckKey = new PluginKey<SpellcheckState>('spellcheck');

export function setEditorSpellcheck(view: EditorView, next: SpellcheckState): void {
  const current = spellcheckKey.getState(view.state);
  if (current?.enabled === next.enabled && current.lang === next.lang) return;
  view.dispatch(view.state.tr.setMeta(spellcheckKey, next));
}

export const Spellcheck = Extension.create<SpellcheckOptions>({
  name: 'spellcheck',

  addOptions() {
    return { initial: () => ({ enabled: true, lang: null }) };
  },

  addProseMirrorPlugins() {
    const { initial } = this.options;
    return [
      new Plugin<SpellcheckState>({
        key: spellcheckKey,
        state: {
          init: () => initial(),
          apply: (tr, value) => (tr.getMeta(spellcheckKey) as SpellcheckState | undefined) ?? value,
        },
        props: {
          attributes: (state): Record<string, string> => {
            const value = spellcheckKey.getState(state);
            if (value === undefined) return {};
            return {
              spellcheck: value.enabled ? 'true' : 'false',
              ...(value.lang === null ? {} : { lang: value.lang }),
            };
          },
        },
      }),
    ];
  },
});
