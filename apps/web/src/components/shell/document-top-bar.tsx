'use client';

import {
  DownloadIcon,
  FileArchiveIcon,
  FileTextIcon,
  FolderInputIcon,
  FolderTreeIcon,
  HistoryIcon,
  LayoutTemplateIcon,
  LinkIcon,
  MoreHorizontalIcon,
  RotateCcwIcon,
  Share2Icon,
  SlidersHorizontalIcon,
  StarIcon,
  StarOffIcon,
  TextIcon,
  TrashIcon,
  UploadIcon,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { type DocumentDetail, type OverviewPinTarget } from '@exocortex/contracts';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@exocortex/ui';

import { useFavoriteToggleCommand } from '@/components/palette/favorite-commands';
import { useOverviewPinCommand } from '@/components/palette/overview-commands';
import { usePageMenuCommands } from '@/components/palette/page-commands';
import { useAskPalette } from '@/components/palette/palette-requests';
import {
  useArchiveDocument,
  useDocumentTree,
  useRestoreDocument,
} from '@/lib/api/document-queries';
import { useIsFavorite, useToggleFavorite } from '@/lib/api/favorite-queries';
import { useInbox } from '@/lib/api/inbox-queries';
import { useDocumentShares } from '@/lib/api/share-queries';
import { useWorkspaces } from '@/lib/api/workspace-queries';

import { AiWorkingHint } from './ai-working-hint';
import { useArchiveConfirm } from './archive-confirm';
import { type CopyPageLink, CopyPageLinkStatus } from './copy-page-link';
import { useGuardedMove } from './guarded-move';
import { useMovePagePicker } from './move-page-picker';
import { OverviewPinMenuItem } from './overview-pin-menu';
import { PageBreadcrumb } from './page-breadcrumb';
import { usePageHistoryDialog } from './page-history-dialog';
import { SaveIndicator } from './save-indicator';
import { ShareDialog } from './share-dialog';
import { SuggestParentDialog } from './suggest-parent-dialog';
import { TemplateSettingsDialog } from './template-settings-dialog';

const AI_RULE_BADGE_KEY = {
  always: 'aiRuleAlways',
  on_demand: 'aiRuleOnDemand',
} as const satisfies Record<'always' | 'on_demand', string>;

/** Breadcrumb, rule badge and the page's own actions. */
export function DocumentTopBar({
  workspaceId,
  documentId,
  detail,
  archived,
  onOpenProperties,
  onOpenImport,
  onOpenNotionImport,
  onExport,
  onOpenRender,
  pageLink,
}: {
  workspaceId: string;
  documentId: string;
  detail: DocumentDetail;
  archived: boolean;
  onOpenProperties: () => void;
  onOpenImport: () => void;
  /** Absent where nothing can be created below the page (issue #390). */
  onOpenNotionImport: (() => void) | undefined;
  onExport: () => void;
  onOpenRender: () => void;
  /** "Link kopieren" and its confirmation, shared with the palette (issue #276). */
  pageLink: CopyPageLink;
}) {
  const t = useTranslations('shell.documentTopBar');
  const router = useRouter();
  const archiveDocument = useArchiveDocument(workspaceId);
  const restoreDocument = useRestoreDocument(workspaceId);
  const workspaces = useWorkspaces();
  const workspaceName = workspaces.data?.find((workspace) => workspace.id === workspaceId)?.name;
  // Not for a page reached through a share: the reader is not a member of this
  // workspace, so asking about its inbox is a refused request on every load.
  const inbox = useInbox(detail.viaShare ? undefined : workspaceId);
  const [filing, setFiling] = React.useState(false);
  const [templateSettings, setTemplateSettings] = React.useState(false);
  const [sharing, setSharing] = React.useState(false);
  const history = usePageHistoryDialog({ documentId, access: detail.access, archived });
  /*
   * Asked on every page view, not only when the dialog opens (issue #83): the
   * badge below is the only thing that tells somebody a page is readable from
   * outside, and the case that matters most is the one they would never open a
   * dialog to check -- a page that is shared because a section above it is.
   */
  const isShared = useIsShared(documentId, detail.viaShare);

  /*
   * Filing is offered where the captured page is read, not only in the tree's
   * context menu (issue #71). Somebody emptying the inbox opens an entry,
   * decides what it is, and that is the moment the question "where does this
   * belong" can be answered -- a menu two levels deep in the navigation is not
   * where that decision gets made.
   */
  const inInbox =
    detail.parentId !== null && detail.parentId === (inbox.data?.inbox?.id ?? null) && !archived;

  // A database asks first and names its rows (issue #330); the palette's
  // command runs through here as well.
  const { confirmArchive, element: archiveConfirm } = useArchiveConfirm();
  const archive = (): void => {
    void confirmArchive(detail).then(async (confirmed) => {
      if (!confirmed) return;
      await archiveDocument.mutateAsync(documentId);
      router.push(`/arbeitsbereich/${workspaceId}`);
    });
  };

  // The same menu, reachable by name from Strg + K (issue #148), plus
  // moving by walking the tree, which the sidebar has usually loaded already.
  // The sidebar's tree, so it costs no second request; a database row is no
  // place to move a page to anyway.
  const tree = useDocumentTree(detail.viaShare ? undefined : workspaceId, { rows: 'count' });
  // The path's menus read the same tree (issue #373).
  const treeNodes = tree.data?.nodes;
  const guardedMove = useGuardedMove({ workspaceId, documentId, title: detail.title });
  // Choosing the place by searching, from the page's own menu (issue #337).
  const movePicker = useMovePagePicker({
    workspaceId,
    detail,
    archived,
    onMove: guardedMove.propose,
  });
  usePageMenuCommands(
    detail,
    archived,
    {
      openTemplate: () => setTemplateSettings(true),
      openShare: () => setSharing(true),
      openHistory: history.open,
      file: () => setFiling(true),
      moveTo: guardedMove.propose,
      openMove: () => movePicker.open?.(),
      archive,
      restore: () => void restoreDocument.mutateAsync(documentId),
    },
    treeNodes,
  );
  useFavoriteToggleCommand(documentId, archived);
  const { pinWorkspaceId, pinTarget } = usePagePin(workspaceId, detail, archived);

  return (
    <div className="flex items-center gap-2 border-b border-border px-6 py-2">
      <PageBreadcrumb
        workspaceId={workspaceId}
        workspaceName={workspaceName}
        detail={detail}
        tree={treeNodes}
      />

      {detail.aiRuleMode !== 'off' ? (
        <Badge variant="muted" data-testid="ai-rule-badge">
          {t(AI_RULE_BADGE_KEY[detail.aiRuleMode])}
        </Badge>
      ) : null}

      {isShared ? (
        <Badge variant="outline" data-testid="share-badge">
          <Share2Icon className="size-3" /> {t('shared')}
        </Badge>
      ) : null}

      <div className="ml-auto flex items-center gap-3">
        {archived ? null : <AiWorkingHint documentId={documentId} />}
        {!archived && detail.access === 'write' ? <SaveIndicator /> : null}

        {inInbox && detail.access === 'write' ? (
          <Button
            variant="outline"
            size="sm"
            data-testid="file-from-inbox"
            onClick={() => setFiling(true)}
          >
            <FolderTreeIcon /> {t('file')}
          </Button>
        ) : null}

        {archived ? (
          <Button
            variant="outline"
            size="sm"
            data-testid="restore-document"
            onClick={() => void restoreDocument.mutateAsync(documentId)}
          >
            <RotateCcwIcon /> {t('restore')}
          </Button>
        ) : null}

        <CopyPageLinkStatus state={pageLink.state} />

        <PageActionsMenu
          documentId={documentId}
          title={detail.title}
          isDatabase={detail.type === 'COLLECTION'}
          canShare={detail.canShare}
          archived={archived}
          onOpenProperties={onOpenProperties}
          descriptionItem={<EditDescriptionItem detail={detail} archived={archived} />}
          onOpenTemplateSettings={() => setTemplateSettings(true)}
          onOpenShare={() => setSharing(true)}
          onOpenHistory={history.open}
          onMove={movePicker.open}
          onCopyLink={pageLink.copy}
          onExport={onExport}
          onOpenRender={onOpenRender}
          onOpenImport={onOpenImport}
          onOpenNotionImport={onOpenNotionImport}
          onArchive={archive}
          pinWorkspaceId={pinWorkspaceId}
          pinTarget={pinTarget}
        />
      </div>

      <SuggestParentDialog
        workspaceId={workspaceId}
        node={filing ? { id: documentId, title: detail.title, parentId: detail.parentId } : null}
        onClose={() => setFiling(false)}
      />

      {guardedMove.dialog}
      {movePicker.element}

      <TemplateSettingsDialog
        workspaceId={workspaceId}
        documentId={documentId}
        documentTitle={detail.title}
        open={templateSettings}
        onOpenChange={setTemplateSettings}
      />

      <ShareDialog
        documentId={documentId}
        documentTitle={detail.title}
        isDatabase={detail.type === 'COLLECTION'}
        open={sharing}
        onOpenChange={setSharing}
      />

      {history.dialog}
      {archiveConfirm}
    </div>
  );
}

/**
 * The page's own actions, in one menu.
 *
 * Extracted from `DocumentTopBar` rather than inlined: the bar had grown past
 * what the complexity rule allows, and a menu of eight entries is a thing in
 * its own right. It takes callbacks and nothing else, so it holds no state and
 * knows nothing about workspaces.
 */
/**
 * "Beschreibung bearbeiten" (issue #451), on a page that can be written. A
 * database has it in the menu beside its views.
 */
function EditDescriptionItem({ detail, archived }: { detail: DocumentDetail; archived: boolean }) {
  const t = useTranslations('document.description');
  const askPalette = useAskPalette();
  if (archived || detail.access === 'read' || detail.type === 'COLLECTION') return null;
  return (
    <DropdownMenuItem
      data-testid="edit-page-description"
      onClick={() => askPalette('edit-description')}
    >
      <TextIcon /> {t(detail.description == null ? 'add' : 'edit')}
    </DropdownMenuItem>
  );
}

function PageActionsMenu({
  documentId,
  title,
  isDatabase,
  canShare,
  archived,
  onOpenProperties,
  descriptionItem,
  onOpenTemplateSettings,
  onOpenShare,
  onOpenHistory,
  onMove,
  onCopyLink,
  onExport,
  onOpenRender,
  onOpenImport,
  onOpenNotionImport,
  onArchive,
  pinWorkspaceId,
  pinTarget,
}: {
  documentId: string;
  title: string;
  /**
   * A database's menu says so (issue #330): with one of its rows open in the
   * side panel, "the page" is ambiguous, and its trash takes every row along.
   */
  isDatabase: boolean;
  canShare: boolean;
  archived: boolean;
  onOpenProperties: () => void;
  descriptionItem: React.ReactNode;
  onOpenTemplateSettings: () => void;
  onOpenShare: () => void;
  onOpenHistory: () => void;
  /** Absent where the page cannot be moved (read only, archived, reached through a share). */
  onMove: (() => void) | undefined;
  onCopyLink: () => void;
  onExport: () => void;
  onOpenRender: () => void;
  onOpenImport: () => void;
  onOpenNotionImport: (() => void) | undefined;
  onArchive: () => void;
  /** The start page this page can be pinned to (issue #432); absent where it cannot. */
  pinWorkspaceId: string | undefined;
  pinTarget: OverviewPinTarget;
}) {
  const t = useTranslations('shell.documentTopBar');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={isDatabase ? t('databaseActions') : t('actions')}
            data-testid="document-actions"
          >
            <MoreHorizontalIcon />
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        {isDatabase ? (
          <>
            <DropdownMenuGroup>
              <DropdownMenuLabel data-testid="document-actions-label" className="max-w-64 truncate">
                {t('databaseLabel', { title: title.trim() === '' ? t('untitled') : title })}
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuItem data-testid="copy-page-link" onClick={onCopyLink}>
          <LinkIcon /> {t('copyLink')}
        </DropdownMenuItem>
        {archived ? null : <FavoriteMenuItem documentId={documentId} />}
        {pinWorkspaceId === undefined ? null : (
          <OverviewPinMenuItem
            workspaceId={pinWorkspaceId}
            target={pinTarget}
            testId="page-pin-overview"
          />
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem data-testid="open-page-properties" onClick={onOpenProperties}>
          <SlidersHorizontalIcon /> {t('properties')}
        </DropdownMenuItem>
        {descriptionItem}
        <DropdownMenuItem data-testid="open-template-settings" onClick={onOpenTemplateSettings}>
          <LayoutTemplateIcon /> {t('template')}
        </DropdownMenuItem>
        {canShare ? (
          <DropdownMenuItem data-testid="open-share" onClick={onOpenShare}>
            <Share2Icon /> {t('share')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem data-testid="open-page-history" onClick={onOpenHistory}>
          <HistoryIcon /> {t('history')}
        </DropdownMenuItem>
        {onMove === undefined ? null : (
          <DropdownMenuItem data-testid="open-move-page" onClick={onMove}>
            <FolderInputIcon /> {isDatabase ? t('moveDatabase') : t('move')}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem data-testid="export-markdown" onClick={onExport}>
          <DownloadIcon /> {t('exportMarkdown')}
        </DropdownMenuItem>
        <DropdownMenuItem data-testid="open-render" onClick={onOpenRender}>
          <FileTextIcon /> {t('render')}
        </DropdownMenuItem>
        <DropdownMenuItem data-testid="open-import" onClick={onOpenImport}>
          <UploadIcon /> {t('importMarkdown')}
        </DropdownMenuItem>
        {onOpenNotionImport === undefined ? null : (
          <DropdownMenuItem data-testid="open-notion-import" onClick={onOpenNotionImport}>
            <FileArchiveIcon /> {t('importNotion')}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          disabled={archived}
          data-testid="archive-document"
          onClick={onArchive}
        >
          <TrashIcon /> {isDatabase ? t('archiveDatabase') : t('archive')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Whether anybody outside this workspace can reach the page (issue #83).
 *
 * Asked on every page view rather than only when the share dialog opens,
 * because the badge it feeds is the only thing that tells somebody a page is
 * readable from outside -- and the case that matters most is the one nobody
 * would open a dialog to check: a page that is shared because a section above
 * it is. A reader who is here through a share is not asked at all; they are
 * told nothing about the other grants on the page.
 */
function useIsShared(documentId: string, viaShare: boolean): boolean {
  const shares = useDocumentShares(documentId, { enabled: !viaShare });
  const live = (shares.data?.shares ?? []).filter((share) => share.revokedAt === null);
  return live.length + (shares.data?.inherited ?? []).length > 0;
}

/**
 * "Zu Favoriten hinzufügen" or "Aus Favoriten entfernen" (issue #309). Its
 * own component so the menu above stays a list of callbacks: the state is
 * the person's favourites, not the page's.
 */
function FavoriteMenuItem({ documentId }: { documentId: string }) {
  const t = useTranslations('shell.documentTopBar');
  const favorite = useIsFavorite(documentId);
  const toggle = useToggleFavorite();
  return (
    <DropdownMenuItem
      data-testid="toggle-favorite"
      disabled={toggle.isPending}
      onClick={() => void toggle.mutateAsync({ documentId, favorite: !favorite })}
    >
      {favorite ? <StarOffIcon /> : <StarIcon />}{' '}
      {favorite ? t('favoriteRemove') : t('favoriteAdd')}
    </DropdownMenuItem>
  );
}

/**
 * Whether this page can go on its workspace's start page (issue #432), and
 * the palette command for it. A database is pinned by one of its views, a
 * reader through a share has no start page here, and a page in the trash
 * would only show as gone.
 */
function usePagePin(
  workspaceId: string,
  detail: DocumentDetail,
  archived: boolean,
): { pinWorkspaceId: string | undefined; pinTarget: OverviewPinTarget } {
  const pinnable = !detail.viaShare && !archived && detail.type === 'PAGE';
  const pinWorkspaceId = pinnable ? workspaceId : undefined;
  const pinTarget = React.useMemo<OverviewPinTarget>(
    () => ({ kind: 'page', documentId: detail.id, blockId: null }),
    [detail.id],
  );
  useOverviewPinCommand('page', pinWorkspaceId, pinTarget);
  return { pinWorkspaceId, pinTarget };
}
