'use client';

import { type Editor } from '@tiptap/react';
import * as React from 'react';

import { useSpellcheckAttributes } from '@/lib/api/preferences-queries';

import { setEditorSpellcheck } from './spellcheck';

/**
 * Hands the reader's spell check setting to the running editor (issue #294).
 * Renders nothing, like `ActiveBlockMarkerSync` beside it.
 */
export function SpellcheckSync({ editor }: { editor: Editor }) {
  const { spellCheck, lang } = useSpellcheckAttributes();
  React.useEffect(() => {
    if (editor.isDestroyed) return;
    setEditorSpellcheck(editor.view, { enabled: spellCheck, lang });
  }, [editor, spellCheck, lang]);
  return null;
}
