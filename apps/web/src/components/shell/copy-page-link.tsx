'use client';

import { CheckIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DocumentType } from '@exocortex/contracts';
import { cn } from '@exocortex/ui';

import { useDocumentHrefs } from '@/lib/document-href-context';

/** How long the confirmation beside the page's menu stays. */
const CONFIRMATION_MS = 2500;

export type CopyPageLinkState = 'idle' | 'copied' | 'failed';

export interface CopyPageLink {
  copy: () => void;
  state: CopyPageLinkState;
}

/**
 * "Link kopieren" for the open page (issue #276), the one implementation the
 * page's menu and `Strg + K` both call.
 *
 * The address is the one this reader opens the page at: the workspace address
 * for a member, `/geteilt/<id>` inside the shared view (`useDocumentHrefs`,
 * issue #327), so a recipient never copies a door that is closed to them.
 * Pasted into a page it becomes a page reference, pasted into the AI chat the
 * run is told which page it means.
 *
 * The menu closes on the click, so the confirmation cannot be the item's own
 * label the way the other copy buttons do it; it is a short status beside the
 * menu's button instead, announced politely.
 */
export function useCopyPageLink(input: {
  workspaceId: string;
  documentId: string;
  type: DocumentType;
}): CopyPageLink {
  const hrefs = useDocumentHrefs();
  const [state, setState] = React.useState<CopyPageLinkState>('idle');
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const settle = React.useCallback((next: CopyPageLinkState): void => {
    setState(next);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), CONFIRMATION_MS);
  }, []);

  const { workspaceId, documentId, type } = input;
  const copy = React.useCallback((): void => {
    const address = `${window.location.origin}${hrefs.href(workspaceId, documentId, type)}`;
    // A clipboard the browser refuses (no permission, an insecure origin) is
    // said out loud: a confirmation that never comes reads as "it worked".
    window.navigator.clipboard.writeText(address).then(
      () => settle('copied'),
      () => settle('failed'),
    );
  }, [documentId, hrefs, settle, type, workspaceId]);

  return { copy, state };
}

/** The short confirmation beside the page's menu. Always mounted, so it is announced. */
export function CopyPageLinkStatus({ state }: { state: CopyPageLinkState }) {
  const t = useTranslations('shell.documentTopBar');
  return (
    <span
      role="status"
      aria-live="polite"
      data-testid="copy-page-link-status"
      data-state={state}
      className={cn(
        'flex shrink-0 items-center gap-1 text-xs',
        state === 'failed' ? 'text-destructive-text' : 'text-muted-foreground',
      )}
    >
      {state === 'copied' ? (
        <>
          <CheckIcon aria-hidden className="size-3.5" /> {t('linkCopied')}
        </>
      ) : state === 'failed' ? (
        t('linkCopyFailed')
      ) : null}
    </span>
  );
}
