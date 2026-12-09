'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DocumentLinkMatch } from '@exocortex/contracts';
import { type LinkTarget, sameInstallationTarget } from '@exocortex/editor';
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  prefersReducedMotion,
} from '@exocortex/ui';

import { DocumentIcon } from '@/components/document/document-icon';
import { ApiError } from '@/lib/api/client';
import { useCreateDocument } from '@/lib/api/document-queries';
import { pageLinkQueryOptions } from '@/lib/api/page-link-queries';
import { queryKeys } from '@/lib/api/query-keys';
import { useWorkspaces } from '@/lib/api/workspace-queries';
import { useDocumentHrefs } from '@/lib/document-href-context';
import { openInNewTab } from '@/lib/external-links';

import { type FollowLink, type FollowLinkOptions } from './follow-link-context';
import { flashJumpTarget } from './jump-target';

type PendingDialog =
  | { mode: 'ambiguous'; title: string; matches: readonly DocumentLinkMatch[] }
  | { mode: 'missing'; title: string }
  | { mode: 'error'; message: string };

export interface UseLinkNavigationOptions {
  workspaceId: string;
}

export interface LinkNavigationController {
  follow: FollowLink;
  /** The three dialogs this can show; render it once next to the editor. */
  element: React.ReactNode;
}

/**
 * Everything a click on a resolved link target does outside the editor's own
 * state: opening a new tab, pushing a route, or — for a `wiki:` title —
 * looking it up and showing whichever of three dialogs the result calls for.
 *
 * Named and shaped like `useBlockPrompt`: an `ask`-style entry point plus an
 * `element` to render once. The click path itself never touches the Yjs
 * document (no `chain()`, no `focus()`, ADR-016 does not apply here), so
 * following a link is never a collaborative edit.
 */
export function useLinkNavigation({
  workspaceId,
}: UseLinkNavigationOptions): LinkNavigationController {
  const t = useTranslations('editor.linkNavigation');
  const router = useRouter();
  const queryClient = useQueryClient();
  const workspaces = useWorkspaces();
  const createDocument = useCreateDocument(workspaceId);
  const [pending, setPending] = React.useState<PendingDialog | null>(null);
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);
  // In the shared view a link to another page stays there (issue #327).
  const hrefs = useDocumentHrefs();

  // `editable` alone is not enough: an archived page is read-only, but the
  // member who opened it may still create a page from a dead link on it.
  const role = workspaces.data?.find((workspace) => workspace.id === workspaceId)?.role;
  const canCreate = role === 'OWNER' || role === 'ADMIN' || role === 'MEMBER';

  /** `router.push` or a second tab, whichever the click asked for. */
  const goTo = React.useCallback(
    (path: string, newTab: boolean): void => {
      const target = hrefs.rewrite(path);
      if (newTab) openInNewTab(target, 'noopener');
      else router.push(target);
    },
    [hrefs, router],
  );

  const followWiki = React.useCallback(
    async (
      reference: { title: string; documentId?: string | null },
      newTab: boolean,
    ): Promise<void> => {
      let response;
      try {
        response = await queryClient.fetchQuery(pageLinkQueryOptions(workspaceId, reference));
      } catch (error) {
        setPending({
          mode: 'error',
          message: error instanceof ApiError ? error.message : t('resolveFailed'),
        });
        return;
      }
      if (response.matches.length === 1) {
        goTo(hrefs.href(workspaceId, response.matches[0]?.id ?? ''), newTab);
        return;
      }
      if (response.matches.length === 0) {
        setPending({ mode: 'missing', title: response.title });
        return;
      }
      setPending({ mode: 'ambiguous', title: response.title, matches: response.matches });
    },
    [goTo, hrefs, queryClient, t, workspaceId],
  );

  const follow = React.useCallback<FollowLink>(
    function follow(target: LinkTarget, options: FollowLinkOptions): void {
      switch (target.kind) {
        case 'external': {
          // An address of this installation is a page here, not the web: it
          // opens like a path would, in this tab unless the click asked for
          // another (issue #381).
          const local = sameInstallationTarget(target.url, window.location.origin);
          if (local !== null) {
            follow(local, options);
            return;
          }
          // Everything else leaves eXocortex, and always in a tab of its own
          // (issue #381), whatever the anchor or the click said: replacing the
          // workspace with a foreign site is never what a click meant. In an
          // installed app on Firefox for Android a new tab is dropped, so
          // there it is this window (issue #352).
          openInNewTab(target.url);
          return;
        }
        case 'mailto':
          // A second tab for a `mailto:` would be an empty tab: the handler
          // takes over either way.
          window.location.href = target.url;
          return;
        case 'attachment':
          // A `contenteditable` root does not let the browser follow anchors
          // on its own, so both the download and the open-in-new-tab case are
          // done by hand here. A binary always gets its own tab: replacing the
          // workspace with a PDF viewer is never what a click meant.
          if (options.download) {
            const anchor = document.createElement('a');
            anchor.href = target.path;
            anchor.download = '';
            anchor.click();
          } else {
            openInNewTab(target.path, 'noopener');
          }
          return;
        case 'route':
          goTo(target.path, options.newTab);
          return;
        case 'anchor': {
          // Escaped: the href is whatever the Markdown said, and a quote in it
          // would otherwise throw out of the selector.
          const block = document.querySelector<HTMLElement>(
            `[data-block-id="${CSS.escape(target.blockId)}"]`,
          );
          if (block === null) return;
          // The heading is lit where it lands (issue #290), before the scroll
          // starts so the field hears it arrive.
          flashJumpTarget(block, block.closest<HTMLElement>('.exocortex-page-scroll'));
          const reduced = prefersReducedMotion();
          block.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' });
          return;
        }
        case 'wiki':
          void followWiki(
            { title: target.title, documentId: target.documentId ?? null },
            options.newTab,
          );
          return;
        case 'unknown':
          return;
      }
    },
    [followWiki, goTo],
  );

  const closeDialog = (): void => {
    setPending(null);
    setCreateError(null);
  };

  const createPage = async (title: string): Promise<void> => {
    setCreateError(null);
    setCreating(true);
    try {
      const created = await createDocument.mutateAsync({ title, type: 'PAGE', parentId: null });
      // The title is unchanged, so the same link resolves to the new page next
      // time. Invalidating by title alone would miss a `pageLink` whose cache
      // entry also carries an identity, so the whole namespace goes.
      void queryClient.invalidateQueries({ queryKey: queryKeys.pageLinks(workspaceId) });
      setPending(null);
      router.push(hrefs.href(workspaceId, created.id));
    } catch (error) {
      setCreateError(error instanceof ApiError ? error.message : t('createFailed'));
    } finally {
      setCreating(false);
    }
  };

  const element = (
    <>
      <Dialog open={pending?.mode === 'ambiguous'} onOpenChange={(open) => !open && closeDialog()}>
        <DialogContent data-testid="link-ambiguous-dialog">
          <DialogHeader>
            <DialogTitle>
              {t('ambiguousTitle', { title: pending?.mode === 'ambiguous' ? pending.title : '' })}
            </DialogTitle>
            <DialogDescription>{t('ambiguousDescription')}</DialogDescription>
          </DialogHeader>
          <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto">
            {pending?.mode === 'ambiguous'
              ? pending.matches.map((match) => (
                  <li key={match.id}>
                    <button
                      type="button"
                      data-testid={`link-ambiguous-option-${match.id}`}
                      className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-accent"
                      onClick={() => {
                        closeDialog();
                        router.push(hrefs.href(workspaceId, match.id, match.type));
                      }}
                    >
                      <DocumentIcon
                        icon={match.icon}
                        iconColor={match.iconColor}
                        type={match.type}
                      />
                      <span className="flex-1 truncate">{match.title}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {match.path.map((ancestor) => ancestor.title).join(' / ')}
                      </span>
                      {match.archivedAt === null ? null : (
                        <Badge variant="muted">{t('inTrash')}</Badge>
                      )}
                    </button>
                  </li>
                ))
              : null}
          </ul>
          <DialogFooter>
            <Button variant="ghost" onClick={closeDialog}>
              {t('cancel')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pending?.mode === 'missing'} onOpenChange={(open) => !open && closeDialog()}>
        <DialogContent data-testid="link-missing-dialog">
          <DialogHeader>
            <DialogTitle>{t('missingTitle')}</DialogTitle>
            <DialogDescription>
              {t('missingDescription', { title: pending?.mode === 'missing' ? pending.title : '' })}
            </DialogDescription>
          </DialogHeader>
          {createError === null ? null : (
            <p className="text-xs text-destructive-text" role="alert">
              {createError}
            </p>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={closeDialog}>
              {t('cancel')}
            </Button>
            {canCreate && pending?.mode === 'missing' ? (
              <Button
                data-testid="link-create-page"
                disabled={creating}
                onClick={() => void createPage(pending.title)}
              >
                {t('createPage')}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pending?.mode === 'error'} onOpenChange={(open) => !open && closeDialog()}>
        <DialogContent data-testid="link-error-dialog">
          <DialogHeader>
            <DialogTitle>{t('errorTitle')}</DialogTitle>
            <DialogDescription>
              {pending?.mode === 'error' ? pending.message : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={closeDialog}>
              {t('close')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );

  return { follow, element };
}
