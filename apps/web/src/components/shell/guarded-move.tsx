'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DocumentShare, type ShareListResponse } from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@exocortex/ui';

import { ApiError, apiRequest } from '@/lib/api/client';
import { useMoveDocument } from '@/lib/api/document-queries';
import { messageForCode } from '@/lib/api/error-messages';
import { shareKeys } from '@/lib/api/share-queries';

export interface MoveTarget {
  parentId: string | null;
  title: string;
  /**
   * Another workspace (issue #337). Absent or the page's own means a move
   * inside it; a different one carries the whole subtree across, which the
   * API allows only where the caller may write in both.
   */
  workspaceId?: string;
  /** The target is a database: the page becomes one of its rows (issue #451). */
  becomesRow?: boolean;
}

/** What the dialog asks, or that the move was refused. */
type MoveQuestion = 'failed' | 'workspace' | 'row' | 'share';

const MOVE_TITLES = {
  failed: 'failedTitle',
  workspace: 'workspaceTitle',
  row: 'rowTitle',
  share: 'title',
} as const satisfies Record<MoveQuestion, string>;

function questionOf(
  target: MoveTarget | undefined,
  failed: boolean,
  workspaceId: string,
): MoveQuestion {
  if (failed || target === undefined) return 'failed';
  if (target.workspaceId !== undefined && target.workspaceId !== workspaceId) return 'workspace';
  return target.becomesRow === true ? 'row' : 'share';
}

/**
 * Moving a page to a place chosen by name, from the palette (issue #148).
 *
 * The same question `SuggestParentDialog` asks before a page lands in a
 * shared branch (issue #83, ADR-044): moving it there shares it, and nothing
 * about choosing a row in a list looks like sharing. A target that inherits
 * nothing moves straight away and no dialog appears; one that does stops and
 * says what it would hand over. A move the server refuses says why here too,
 * because the palette that started it has closed.
 *
 * A move into another workspace (issue #337) always asks first, with the
 * sentence the tree's workspace dialog uses: its members see the page and
 * everything under it afterwards. The open page then follows it to its new
 * address, so it stays open and editable.
 */
export function useGuardedMove({
  workspaceId,
  documentId,
  title,
}: {
  workspaceId: string;
  documentId: string;
  title: string;
}): { propose: (target: MoveTarget) => void; dialog: React.ReactNode } {
  const t = useTranslations('dialogs.suggestParent');
  const tMove = useTranslations('dialogs.guardedMove');
  const tWorkspace = useTranslations('dialogs.moveWorkspace');
  const router = useRouter();
  const queryClient = useQueryClient();
  const moveDocument = useMoveDocument(workspaceId);
  const [warning, setWarning] = React.useState<{
    target: MoveTarget;
    shares: DocumentShare[];
  } | null>(null);
  const [failed, setFailed] = React.useState(false);

  const isForeign = (target: MoveTarget): target is MoveTarget & { workspaceId: string } =>
    target.workspaceId !== undefined && target.workspaceId !== workspaceId;

  const move = (target: MoveTarget): void => {
    setFailed(false);
    const foreign = isForeign(target) ? target.workspaceId : undefined;
    void moveDocument
      .mutateAsync({
        documentId,
        request:
          foreign === undefined
            ? { parentId: target.parentId }
            : { parentId: target.parentId, workspaceId: foreign },
      })
      .then(() => {
        // The page can no longer be shown under its old workspace's address.
        if (foreign !== undefined) router.push(`/arbeitsbereich/${foreign}/seite/${documentId}`);
      })
      .catch(() => setFailed(true));
  };

  const propose = (target: MoveTarget): void => {
    setWarning(null);
    const parentId = target.parentId;
    // The workspace root inherits nothing by definition, so it never waits --
    // unless it is another workspace's, whose members are the question.
    if (parentId === null) {
      if (isForeign(target)) setWarning({ target, shares: [] });
      else move(target);
      return;
    }
    void queryClient
      .fetchQuery({
        queryKey: shareKeys.inherited(parentId),
        queryFn: () => apiRequest<ShareListResponse>(`/api/documents/${parentId}/inherited-shares`),
        staleTime: 0,
      })
      .then((inherited) => {
        if (inherited.inherited.length === 0 && !isForeign(target) && target.becomesRow !== true) {
          move(target);
        } else setWarning({ target, shares: inherited.inherited });
      })
      .catch(() => setFailed(true));
  };

  const close = (): void => {
    setWarning(null);
    setFailed(false);
  };

  const question = questionOf(warning?.target, failed, workspaceId);
  const sharesIt = warning !== null && warning.shares.length > 0;
  const explain = (): string => {
    const names = { target: warning?.target.title ?? '', title };
    if (question === 'workspace') {
      const shown = tWorkspace('description', { title });
      return warning?.target.becomesRow === true ? `${shown} ${t('becomesRow', names)}` : shown;
    }
    if (question === 'row') return t('becomesRow', names);
    if (question === 'share') return t('shareWarning', names);
    return messageForCode(
      moveDocument.error instanceof ApiError ? moveDocument.error.code : undefined,
    );
  };
  const plainLabel = question === 'workspace' ? tWorkspace('submit') : t('moveAsRow');
  const confirmLabel = sharesIt ? t('moveAnyway') : plainLabel;

  const dialog = (
    <Dialog
      open={warning !== null || failed}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent data-testid="guarded-move-dialog">
        <DialogHeader>
          <DialogTitle>{tMove(MOVE_TITLES[question])}</DialogTitle>
          <DialogDescription>{explain()}</DialogDescription>
        </DialogHeader>
        {warning !== null && warning.shares.length > 0 ? (
          <Alert>
            {question === 'workspace' || question === 'row' ? (
              <AlertDescription>
                {t('shareWarning', { target: warning.target.title, title })}
              </AlertDescription>
            ) : null}
            <AlertDescription>
              <ul className="list-disc pl-4">
                {warning.shares.map((share) => (
                  <li key={share.id}>
                    {share.kind === 'PUBLIC_LINK'
                      ? t('sharePublicLink')
                      : share.grantee === null
                        ? t('shareGranteeUnknown')
                        : t('shareGrantee', { email: share.grantee.email })}
                  </li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {warning !== null ? t('cancel') : t('close')}
          </Button>
          {warning !== null ? (
            <Button
              variant={question === 'row' && !sharesIt ? 'default' : 'destructive'}
              data-testid="guarded-move-confirm"
              onClick={() => {
                const target = warning.target;
                setWarning(null);
                move(target);
              }}
            >
              {confirmLabel}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { propose, dialog };
}
