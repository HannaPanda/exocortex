'use client';

import { type Editor } from '@tiptap/react';
import * as React from 'react';

import { useActiveBlockMarkerPreference } from '@/lib/api/preferences-queries';

import { setActiveBlockMarker } from './active-block-marker';

/**
 * Hands the reader's choice to the line beside the caret's block (issue
 * #238): whether it is there, and whether it runs beside the whole block or
 * only the caret's line (issue #370).
 *
 * Renders nothing. It lives in the editor chrome, like `CommentMarkers`,
 * because the surface must not subscribe to anything: a changed setting is a
 * meta transaction on the running editor, never a rebuilt one.
 */
export function ActiveBlockMarkerSync({ editor }: { editor: Editor }) {
  const { enabled, span } = useActiveBlockMarkerPreference();
  React.useEffect(() => {
    if (editor.isDestroyed) return;
    setActiveBlockMarker(editor.view, { enabled, span });
  }, [editor, enabled, span]);
  return null;
}
