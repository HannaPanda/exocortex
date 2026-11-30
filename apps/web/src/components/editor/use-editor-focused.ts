'use client';

import { type Editor } from '@tiptap/react';
import * as React from 'react';

/**
 * Whether the editor has focus, kept in step with its focus and blur events.
 * A control floating over the text asks it to step aside while somebody
 * writes on a phone, where it would sit on the line being typed.
 */
export function useEditorFocused(editor: Editor): boolean {
  const [focused, setFocused] = React.useState(() => editor.isFocused);
  React.useEffect(() => {
    const onFocus = (): void => setFocused(true);
    const onBlur = (): void => setFocused(false);
    editor.on('focus', onFocus);
    editor.on('blur', onBlur);
    return () => {
      editor.off('focus', onFocus);
      editor.off('blur', onBlur);
    };
  }, [editor]);
  return focused;
}
