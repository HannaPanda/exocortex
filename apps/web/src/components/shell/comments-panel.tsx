'use client';

import {
  CheckIcon,
  ChevronDownIcon,
  CornerDownRightIcon,
  Link2OffIcon,
  MessageSquareIcon,
  PencilIcon,
  RotateCcwIcon,
  Trash2Icon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  type Comment,
  type CommentThread,
  type DocumentDetail,
  type WorkspaceRole,
} from '@exocortex/contracts';
import { Badge, Button, cn, EmptyState, ErrorState, LoadingState, Textarea } from '@exocortex/ui';

import { type CommentAnchorRequest, useCommentAnchor } from '@/components/comments/comment-anchor';
import { LinkedText } from '@/components/linked-text';
import { initialsOf } from '@/components/shell/document-session';
import {
  useCommentRealtimeSync,
  useComments,
  useCreateComment,
  useDeleteComment,
  useResolveComment,
  useUpdateComment,
} from '@/lib/api/comment-queries';
import { useDocument } from '@/lib/api/document-queries';
import { useSessionQuery } from '@/lib/api/session-queries';
import { useWorkspaces } from '@/lib/api/workspace-queries';
import { useFormatter } from '@/lib/formatter';

export interface CommentsPanelProps {
  workspaceId: string | null;
  documentId: string | null;
}

/** Author initials plus name and time. The same line above every remark. */
function CommentByline({ comment }: { comment: Comment }) {
  const t = useTranslations('document.comments');
  const format = useFormatter();
  return (
    <div className="flex items-center gap-2">
      <span
        aria-hidden
        className="grid size-5 shrink-0 place-items-center rounded-full bg-muted text-nano font-medium text-foreground/90"
      >
        {initialsOf(comment.createdBy.name)}
      </span>
      <span className="truncate text-xs font-medium">{comment.createdBy.name}</span>
      <span className="exocortex-numeric shrink-0 text-micro text-muted-foreground">
        {format.dateTime(new Date(comment.createdAt), { dateStyle: 'medium', timeStyle: 'short' })}
      </span>
      {comment.editedAt === null ? null : (
        <span className="shrink-0 text-micro text-muted-foreground">{t('edited')}</span>
      )}
    </div>
  );
}

/** A single remark: its byline, its text, and what the reader may do with it. */
function CommentBody({
  comment,
  canEdit,
  canDelete,
  onEdit,
  onDelete,
  busy,
}: {
  comment: Comment;
  canEdit: boolean;
  canDelete: boolean;
  onEdit: (body: string) => void;
  onDelete: () => void;
  busy: boolean;
}) {
  const t = useTranslations('document.comments');
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState(comment.body);

  if (editing) {
    return (
      <div className="flex flex-col gap-1.5">
        <CommentByline comment={comment} />
        <Textarea
          rows={3}
          value={draft}
          aria-label={t('editLabel')}
          data-testid="comment-edit-input"
          className="text-xs"
          onChange={(event) => setDraft(event.target.value)}
        />
        <div className="flex gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setDraft(comment.body);
              setEditing(false);
            }}
          >
            {t('cancel')}
          </Button>
          <Button
            size="sm"
            disabled={busy || draft.trim().length === 0 || draft.trim() === comment.body}
            data-testid="comment-edit-save"
            onClick={() => {
              onEdit(draft.trim());
              setEditing(false);
            }}
          >
            {t('save')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <CommentByline comment={comment} />
      <p className="text-xs whitespace-pre-wrap">
        <LinkedText text={comment.body} />
      </p>
      {canEdit || canDelete ? (
        <div className="flex gap-1">
          {canEdit ? (
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('editLabel')}
              data-testid="comment-edit"
              onClick={() => setEditing(true)}
            >
              <PencilIcon /> {t('edit')}
            </Button>
          ) : null}
          {canDelete ? (
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('deleteLabel')}
              data-testid="comment-delete"
              disabled={busy}
              onClick={onDelete}
            >
              <Trash2Icon /> {t('delete')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Where a thread hangs: the whole page, a quoted passage, or a passage that is gone. */
function AnchorLine({ thread, onReveal }: { thread: CommentThread; onReveal: () => void }) {
  const t = useTranslations('document.comments');
  const { blockId, anchorText, orphaned } = thread.root;

  if (blockId === null) {
    return <span className="text-micro text-muted-foreground">{t('wholePage')}</span>;
  }

  if (orphaned) {
    return (
      <span className="flex items-center gap-1.5 text-micro text-muted-foreground">
        <Link2OffIcon className="size-3 shrink-0" aria-hidden />
        <Badge variant="muted">{t('orphaned')}</Badge>
        {anchorText === null ? t('anchorDeleted') : t('anchorQuote', { text: anchorText })}
      </span>
    );
  }

  return (
    <button
      type="button"
      className="truncate text-left text-micro text-muted-foreground underline decoration-dotted hover:text-foreground"
      data-testid="comment-reveal-anchor"
      onClick={onReveal}
    >
      {anchorText === null ? t('toAnchor') : t('anchorQuote', { text: anchorText })}
    </button>
  );
}

interface ThreadCardProps {
  thread: CommentThread;
  documentId: string;
  currentUserId: string | null;
  canWrite: boolean;
  /** ADMIN and OWNER may delete a remark that is not theirs. */
  canModerate: boolean;
  highlighted: boolean;
}

function ThreadCard({
  thread,
  documentId,
  currentUserId,
  canWrite,
  canModerate,
  highlighted,
}: ThreadCardProps) {
  const t = useTranslations('document.comments');
  const { revealBlock } = useCommentAnchor();
  const createComment = useCreateComment(documentId);
  const updateComment = useUpdateComment(documentId);
  const resolveComment = useResolveComment(documentId);
  const deleteComment = useDeleteComment(documentId);

  const [replyOpen, setReplyOpen] = React.useState(false);
  const [replyDraft, setReplyDraft] = React.useState('');
  const cardRef = React.useRef<HTMLElement>(null);

  const resolved = thread.root.resolvedAt !== null;
  // A resolved thread collapses to its first line instead of being deleted: the
  // discussion is the record of why the page reads the way it does. Being
  // pointed at from the text overrides the collapse without touching it, so
  // the thread folds back up again once the reader moves on.
  const [collapsed, setCollapsed] = React.useState(resolved);
  const expanded = !collapsed || highlighted;

  // Scrolling is an external system, which is what an effect is for; the
  // expansion above is derived instead, so no render cascades from it.
  React.useEffect(() => {
    if (!highlighted) return;
    cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlighted]);

  const busy =
    createComment.isPending ||
    updateComment.isPending ||
    resolveComment.isPending ||
    deleteComment.isPending;

  const mayTouch = (comment: Comment): { edit: boolean; remove: boolean } => ({
    edit: canWrite && comment.createdBy.id === currentUserId,
    remove: canWrite && (comment.createdBy.id === currentUserId || canModerate),
  });

  return (
    <section
      ref={cardRef}
      data-testid="comment-thread"
      data-resolved={resolved ? '' : undefined}
      className={cn(
        'flex flex-col gap-2 rounded-md border px-2 py-2',
        resolved ? 'border-border bg-muted/40' : 'border-border',
        highlighted ? 'ring-2 ring-ring' : undefined,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <AnchorLine
          thread={thread}
          onReveal={() => {
            if (thread.root.blockId !== null) revealBlock(thread.root.blockId);
          }}
        />
        {resolved ? (
          <button
            type="button"
            className="flex shrink-0 items-center gap-1 text-micro text-muted-foreground"
            aria-expanded={expanded}
            data-testid="comment-thread-toggle"
            onClick={() => setCollapsed((closed) => !closed)}
          >
            <ChevronDownIcon
              className={cn('size-3 transition-transform', expanded ? 'rotate-180' : undefined)}
            />
            {t('resolved')}
          </button>
        ) : null}
      </div>

      {expanded ? (
        <>
          <CommentBody
            comment={thread.root}
            canEdit={mayTouch(thread.root).edit}
            canDelete={mayTouch(thread.root).remove}
            busy={busy}
            onEdit={(body) => {
              void updateComment.mutateAsync({ commentId: thread.root.id, body });
            }}
            onDelete={() => void deleteComment.mutateAsync(thread.root.id)}
          />

          {thread.replies.length === 0 ? null : (
            <div className="flex flex-col gap-2 border-l border-border pl-2">
              {thread.replies.map((reply) => (
                <CommentBody
                  key={reply.id}
                  comment={reply}
                  canEdit={mayTouch(reply).edit}
                  canDelete={mayTouch(reply).remove}
                  busy={busy}
                  onEdit={(body) => {
                    void updateComment.mutateAsync({ commentId: reply.id, body });
                  }}
                  onDelete={() => void deleteComment.mutateAsync(reply.id)}
                />
              ))}
            </div>
          )}

          {canWrite ? (
            <div className="flex flex-col gap-1.5">
              {replyOpen ? (
                <>
                  <Textarea
                    rows={2}
                    autoFocus
                    value={replyDraft}
                    placeholder={t('replyPlaceholder')}
                    aria-label={t('replyLabel')}
                    data-testid="comment-reply-input"
                    className="text-xs"
                    onChange={(event) => setReplyDraft(event.target.value)}
                  />
                  <div className="flex gap-1.5">
                    <Button variant="ghost" size="sm" onClick={() => setReplyOpen(false)}>
                      {t('cancel')}
                    </Button>
                    <Button
                      size="sm"
                      disabled={busy || replyDraft.trim().length === 0}
                      data-testid="comment-reply-submit"
                      onClick={() => {
                        void createComment
                          .mutateAsync({ body: replyDraft.trim(), parentId: thread.root.id })
                          .then(() => {
                            setReplyDraft('');
                            setReplyOpen(false);
                          });
                      }}
                    >
                      {t('reply')}
                    </Button>
                  </div>
                </>
              ) : (
                <div className="flex gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    data-testid="comment-reply"
                    onClick={() => setReplyOpen(true)}
                  >
                    <CornerDownRightIcon /> {t('reply')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    data-testid="comment-resolve"
                    onClick={() => {
                      void resolveComment.mutateAsync({
                        commentId: thread.root.id,
                        resolved: !resolved,
                      });
                    }}
                  >
                    {resolved ? (
                      <>
                        <RotateCcwIcon /> {t('reopen')}
                      </>
                    ) : (
                      <>
                        <CheckIcon /> {t('resolve')}
                      </>
                    )}
                  </Button>
                </div>
              )}
            </div>
          ) : null}
        </>
      ) : (
        <p className="line-clamp-1 text-xs text-muted-foreground">{thread.root.body}</p>
      )}
    </section>
  );
}

/** The composer for a new thread: page-wide, or anchored to the marked passage. */
function NewThreadComposer({
  documentId,
  anchor,
  onDone,
}: {
  documentId: string;
  anchor: { blockId: string | null; quote: string };
  onDone: () => void;
}) {
  const t = useTranslations('document.comments');
  const createComment = useCreateComment(documentId);
  const [draft, setDraft] = React.useState('');
  const quote = anchor.quote.trim();

  const submit = (): void => {
    const body = draft.trim();
    if (body.length === 0) return;
    void createComment
      .mutateAsync({
        body,
        blockId: anchor.blockId,
        // The quote is only worth storing for an anchored thread; a page-wide
        // remark has nothing that could go missing.
        anchorText: anchor.blockId === null || quote.length === 0 ? null : quote,
      })
      .then(() => {
        setDraft('');
        onDone();
      });
  };

  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-border bg-card px-2 py-2">
      {anchor.blockId === null ? (
        <span className="text-micro text-muted-foreground">{t('composerPage')}</span>
      ) : (
        <span className="truncate text-micro text-muted-foreground">
          {quote.length === 0 ? t('composerAnchor') : t('composerQuote', { quote })}
        </span>
      )}
      <Textarea
        rows={3}
        value={draft}
        placeholder={t('newPlaceholder')}
        aria-label={t('newLabel')}
        data-testid="comment-new-input"
        className="text-xs"
        onChange={(event) => setDraft(event.target.value)}
      />
      <div className="flex gap-1.5">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setDraft('');
            onDone();
          }}
        >
          {t('cancel')}
        </Button>
        <Button
          size="sm"
          disabled={createComment.isPending || draft.trim().length === 0}
          data-testid="comment-new-submit"
          onClick={submit}
        >
          {t('submit')}
        </Button>
      </div>
    </div>
  );
}

/**
 * The "Kommentare" tab: every thread of the open page (issue #18).
 *
 * Open threads first, resolved ones collapsed underneath — never deleted, since
 * a resolved discussion is the record of why a page reads the way it does. A
 * thread whose anchored block has been deleted stays too and says it is
 * orphaned, with the quote taken when it was written.
 */
export function CommentsPanel({ workspaceId, documentId }: CommentsPanelProps) {
  const t = useTranslations('document.comments');
  const session = useSessionQuery();
  const workspaces = useWorkspaces();
  const document = useDocument(documentId ?? undefined);
  const comments = useComments(documentId ?? undefined);
  const { request, clearRequest } = useCommentAnchor();

  useCommentRealtimeSync(documentId);

  // "Neu" in this panel's own header. The editor's requests are read below
  // rather than copied into state: mirroring them would need an effect, and an
  // effect that calls `setState` is a render cascade for something that is
  // already a plain function of the props.
  const [composingPageWide, setComposingPageWide] = React.useState(false);

  const { editorRequest, composing, highlightedBlockId } = resolveComposerState(
    request,
    documentId,
    composingPageWide,
  );

  const closeComposer = (): void => {
    setComposingPageWide(false);
    clearRequest();
  };

  if (documentId === null || workspaceId === null) {
    return (
      <EmptyState
        title={t('noPageTitle')}
        description={t('noPageDescription')}
        icon={MessageSquareIcon}
      />
    );
  }

  if (comments.isPending || document.isPending) {
    return <LoadingState variant="skeleton" rows={4} label={t('loading')} />;
  }
  if (comments.isError) {
    return (
      <ErrorState
        title={t('unavailableTitle')}
        description={t('unavailableDescription')}
        onRetry={() => void comments.refetch()}
      />
    );
  }

  const { canWrite, canModerate, currentUserId } = resolvePermissions({
    detail: document.isSuccess ? document.data : null,
    role: workspaces.data?.find((workspace) => workspace.id === workspaceId)?.role ?? null,
    userId: session.data?.user?.id ?? null,
  });

  const { threads, openCount, resolvedCount } = comments.data;

  return (
    <CommentsList
      documentId={documentId}
      threads={threads}
      openCount={openCount}
      resolvedCount={resolvedCount}
      canWrite={canWrite}
      canModerate={canModerate}
      currentUserId={currentUserId}
      highlightedBlockId={highlightedBlockId}
      composing={composing}
      composerKey={editorRequest?.requestId ?? 'page'}
      onStartPageWide={() => setComposingPageWide(true)}
      onCloseComposer={closeComposer}
    />
  );
}

/** The panel's rendered half, once it is known there is something to render. */
function CommentsList({
  documentId,
  threads,
  openCount,
  resolvedCount,
  canWrite,
  canModerate,
  currentUserId,
  highlightedBlockId,
  composing,
  composerKey,
  onStartPageWide,
  onCloseComposer,
}: {
  documentId: string;
  threads: CommentThread[];
  openCount: number;
  resolvedCount: number;
  canWrite: boolean;
  canModerate: boolean;
  currentUserId: string | null;
  highlightedBlockId: string | null;
  composing: { blockId: string | null; quote: string } | null;
  composerKey: string | number;
  onStartPageWide: () => void;
  onCloseComposer: () => void;
}) {
  const t = useTranslations('document.comments');
  return (
    <div className="flex flex-col gap-3" data-testid="comments-panel">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          {t.rich('counts', {
            open: openCount,
            resolved: resolvedCount,
            number: (chunks) => <span className="exocortex-numeric">{chunks}</span>,
          })}
        </span>
        {canWrite && composing === null ? (
          <Button variant="ghost" size="sm" data-testid="comment-new" onClick={onStartPageWide}>
            <MessageSquareIcon /> {t('new')}
          </Button>
        ) : null}
      </div>

      {composing === null ? null : (
        <NewThreadComposer
          // Remounting per request empties the field when a different passage
          // is picked, without an effect copying the anchor into state.
          key={composerKey}
          documentId={documentId}
          anchor={composing}
          onDone={onCloseComposer}
        />
      )}

      {threads.length === 0 ? (
        <EmptyState
          title={t('emptyTitle')}
          description={canWrite ? t('emptyWritable') : t('emptyReadOnly')}
          icon={MessageSquareIcon}
        />
      ) : (
        threads.map((thread) => (
          <ThreadCard
            key={thread.root.id}
            thread={thread}
            documentId={documentId}
            currentUserId={currentUserId}
            canWrite={canWrite}
            canModerate={canModerate}
            highlighted={highlightedBlockId !== null && thread.root.blockId === highlightedBlockId}
          />
        ))
      )}
    </div>
  );
}

/**
 * What this reader may do, decided the way the API decides it.
 *
 * The same bar the API applies: a reader and an archived page may not be
 * commented on, and only an ADMIN or OWNER may remove a remark that is not
 * theirs (`canDeleteComment`). Hiding a button keeps the panel from offering an
 * action the API would refuse; the API stays the one that decides.
 */
function resolvePermissions(input: {
  detail: DocumentDetail | null;
  role: WorkspaceRole | null;
  userId: string | null;
}): { canWrite: boolean; canModerate: boolean; currentUserId: string | null } {
  const { detail } = input;
  return {
    canWrite: detail !== null && detail.access === 'write' && detail.archivedAt === null,
    canModerate: input.role === 'ADMIN' || input.role === 'OWNER',
    currentUserId: input.userId,
  };
}

/**
 * What the panel should be showing, from the editor's request and its own
 * "Neu" button.
 *
 * The editor's requests are read rather than copied into state: mirroring them
 * would need an effect, and an effect that calls `setState` is a render cascade
 * for something that is already a plain function of the props.
 */
function resolveComposerState(
  request: CommentAnchorRequest | null,
  documentId: string | null,
  composingPageWide: boolean,
): {
  editorRequest: CommentAnchorRequest | null;
  composing: { blockId: string | null; quote: string } | null;
  highlightedBlockId: string | null;
} {
  const editorRequest = request !== null && request.documentId === documentId ? request : null;
  if (editorRequest?.kind === 'compose') {
    return {
      editorRequest,
      composing: { blockId: editorRequest.blockId, quote: editorRequest.quote },
      highlightedBlockId: null,
    };
  }
  return {
    editorRequest,
    composing: composingPageWide ? { blockId: null, quote: '' } : null,
    highlightedBlockId: editorRequest?.kind === 'focus' ? editorRequest.blockId : null,
  };
}
