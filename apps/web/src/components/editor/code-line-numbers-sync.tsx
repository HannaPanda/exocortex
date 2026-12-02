'use client';

import { type Editor } from '@tiptap/react';
import * as React from 'react';

import { setCodeLineNumbers } from '@exocortex/editor';

import { useCodeLineNumbersPreference } from '@/lib/api/preferences-queries';

/**
 * Hands the reader's line number setting to the running editor (issue #321),
 * on a page they write on and on one they only read. Renders nothing, like
 * `SpellcheckSync`.
 */
export function CodeLineNumbersSync({ editor }: { editor: Editor }) {
  const { mode } = useCodeLineNumbersPreference();
  React.useEffect(() => {
    if (editor.isDestroyed) return;
    setCodeLineNumbers(editor.view, mode);
  }, [editor, mode]);
  return null;
}
