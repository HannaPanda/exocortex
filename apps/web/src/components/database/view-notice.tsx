'use client';

import { XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button, cn } from '@exocortex/ui';

/** One line above a view: why something did not happen, or a hint about what did. */
export function ViewNotice({
  failure,
  hint = null,
  onDismiss,
  testId,
}: {
  failure: string | null;
  hint?: string | null;
  onDismiss: () => void;
  testId: string;
}) {
  const t = useTranslations('database.board');
  const text = failure ?? hint;
  if (text === null) return null;
  return (
    <div
      role={failure === null ? 'status' : 'alert'}
      data-testid={testId}
      className={cn(
        'flex items-center gap-1 px-3 pt-2 text-sm',
        failure === null ? 'text-muted-foreground' : 'text-destructive-text',
      )}
    >
      <span className="min-w-0 flex-1">{text}</span>
      <Button variant="ghost" size="icon-sm" aria-label={t('dismiss')} onClick={onDismiss}>
        <XIcon className="size-3.5" />
      </Button>
    </div>
  );
}
