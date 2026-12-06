'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

/**
 * What a conversation is called on screen (issue #360).
 *
 * A conversation without a title stores none, so the placeholder is the
 * reader's own word rather than a German default written into the row
 * (ADR-062).
 */
export function useConversationTitle(): (title: string | null | undefined) => string {
  const t = useTranslations('ai.conversations');
  return React.useCallback(
    (title) =>
      title === null || title === undefined || title.trim().length === 0 ? t('untitled') : title,
    [t],
  );
}
