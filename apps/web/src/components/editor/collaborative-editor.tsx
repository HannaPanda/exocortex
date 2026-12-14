'use client';

import { useQueryClient } from '@tanstack/react-query';
import { type NodeViewProps } from '@tiptap/core';
import { Collaboration } from '@tiptap/extension-collaboration';
import { CollaborationCaret } from '@tiptap/extension-collaboration-caret';
import { FileHandler } from '@tiptap/extension-file-handler';
import { type Editor, EditorContent, ReactNodeViewRenderer, useEditor } from '@tiptap/react';
import { useLocale, useMessages, useTimeZone, useTranslations } from 'next-intl';
import * as React from 'react';

import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  type DocumentDetail,
  type DocumentSummary,
  type DocumentTreeNode,
} from '@exocortex/contracts';
import {
  type BlockCatalogEntry,
  BREADCRUMB_PATH_ATTRIBUTE,
  type BreadcrumbCrumb,
  buildEditorExtensions,
  LinePlaceholder,
  YJS_DOCUMENT_FIELD,
} from '@exocortex/editor';
import { ErrorState, LoadingState } from '@exocortex/ui';

import { DatabaseEmbedNodeView } from '@/components/database/database-embed-node-view';
import { ImageLightboxArea } from '@/components/document/image-lightbox-area';
import { ActiveBlockMarkerSync } from '@/components/editor/active-block-marker-sync';
import { AgentEditMarkers, createAgentEditMarkers } from '@/components/editor/agent-edit-markers';
import { AiSelectionReporter } from '@/components/editor/ai-selection-reporter';
import { AnswerInsertTarget } from '@/components/editor/answer-insert-target';
import { BlockHandle } from '@/components/editor/block-handle';
import { useLocalizedBlockCatalog } from '@/components/editor/block-labels';
import { useBlockPrompt } from '@/components/editor/block-prompt';
import { CalloutMenu } from '@/components/editor/callout-menu';
import { CodeBlockToolbar } from '@/components/editor/code-block-toolbar';
import { CodeLineNumbersSync } from '@/components/editor/code-line-numbers-sync';
import { renderCaret, renderCaretSelection } from '@/components/editor/collaboration-caret-render';
import {
  type Connection,
  useCollaborationConnection,
} from '@/components/editor/collaboration-connection';
import { CommentMarkers, createCommentMarkers } from '@/components/editor/comment-markers';
import {
  type AskDatabaseEmbed,
  DatabaseEmbedPromptContext,
  type DatabaseEmbedSelection,
} from '@/components/editor/database-embed-context';
import {
  DestructiveConfirmProvider,
  useDestructiveConfirmDialog,
} from '@/components/editor/destructive-confirm';
import { EditorUploadList, useEditorUploads } from '@/components/editor/editor-uploads';
import { useEditorWords } from '@/components/editor/editor-words';
import {
  createEmojiShortcodeExtension,
  createEmojiShortcodeKeyboard,
  EmojiShortcodeMenu,
} from '@/components/editor/emoji-shortcode-menu';
import { type FollowLink, FollowLinkContext } from '@/components/editor/follow-link-context';
import { ImageEditProvider, useImageEditDialog } from '@/components/editor/image-edit-dialog';
import { ImageMenu } from '@/components/editor/image-menu';
import { LinkBubble } from '@/components/editor/link-bubble';
import { followFromEvent, notePointerType } from '@/components/editor/link-click';
import { useLinkNavigation } from '@/components/editor/link-navigation';
import {
  createMentionExtension,
  createMentionKeyboard,
  MentionMenu,
} from '@/components/editor/mention-menu';
import { liveViewRenderers } from '@/components/editor/node-view-controls';
import { PageJumps } from '@/components/editor/page-jumps';
import {
  type AskPageLink,
  PageLinkPromptContext,
  type PageLinkSelection,
} from '@/components/editor/page-link-context';
import { PageLinkNodeView } from '@/components/editor/page-link-node-view';
import { PageOutline } from '@/components/editor/page-outline/page-outline';
import { SelectionToolbar } from '@/components/editor/selection-toolbar';
import { useSlashInlineActions } from '@/components/editor/slash-inline-actions';
import {
  createSlashExtension,
  createSlashKeyboard,
  SlashMenu,
} from '@/components/editor/slash-menu';
import { SpellcheckSync } from '@/components/editor/spellcheck-sync';
import { type SuggestionKeyboard } from '@/components/editor/suggestion-menu';
import { TableToolbar } from '@/components/editor/table-toolbar';
import { TransclusionNodeView } from '@/components/editor/transclusion-node-view';
import { createWikiLinkMarkers, WikiLinkMarkers } from '@/components/editor/wiki-link-markers';
import { useLatest } from '@/components/palette/contributions';
import { SavedQueryNodeView } from '@/components/search/saved-query-node-view';
import {
  presenceColor,
  type PresenceUser,
  useDocumentSession,
} from '@/components/shell/document-session';
import { attachmentMediaInfoResolverFor } from '@/lib/api/attachment-info';
import { uploadAttachment } from '@/lib/api/attachment-queries';
import { apiRequest } from '@/lib/api/client';
import { useDocumentTree } from '@/lib/api/document-queries';
import { useLinkTitleLookup } from '@/lib/api/link-title-queries';
import { useSpellcheckAttributes } from '@/lib/api/preferences-queries';
import { queryKeys } from '@/lib/api/query-keys';
import { useSymbolShortcutsPreference } from '@/lib/api/symbol-shortcuts-preference';

import { ActiveBlockMarker } from './active-block-marker';
import { BlockMarquee } from './block-marquee';
import { BlockNodeRange } from './node-range';
import { PageAddressPaste } from './page-address-paste';
import { PaletteFileUpload } from './palette-file-upload';
import { ReadingPointKeeper } from './reading-point';
import {
  type AskSavedQueryEmbed,
  SavedQueryEmbedPromptContext,
  type SavedQueryEmbedSelection,
} from './saved-query-embed-context';
import { Spellcheck } from './spellcheck';
import { SymbolShortcuts } from './symbol-shortcuts';
import { WebAddressPaste } from './web-address-paste';
import { WritingRoom } from './writing-room';

interface CollaborativeEditorProps {
  workspaceId: string;
  documentId: string;
  documentTitle: string;
  currentUser: { id: string; name: string };
  /** `read` disables all editing, e.g. for archived pages or guests. */
  access: 'read' | 'write';
  /** Ancestor path, read by the breadcrumb block. */
  breadcrumb: readonly BreadcrumbCrumb[];
}

/** Depth-first flattening of the page tree, for the mention menu. */
function flattenTree(nodes: readonly DocumentTreeNode[]): DocumentSummary[] {
  return nodes.flatMap((node) => [node, ...flattenTree(node.children)]);
}

/**
 * Picks the block type for an uploaded file from its MIME type.
 *
 * An image becomes an image, a video a player, everything else a download link:
 * the block a reader gets should match what the file actually is.
 */
function mediaNodeFor(
  mimeType: string,
  uploaded: { src: string; name: string },
): { type: string; attrs: Record<string, string> } {
  if (mimeType.startsWith('image/')) {
    return { type: 'image', attrs: { src: uploaded.src, alt: uploaded.name } };
  }
  if (mimeType.startsWith('video/')) {
    return { type: 'video', attrs: { src: uploaded.src, name: uploaded.name } };
  }
  if (mimeType.startsWith('audio/')) {
    return { type: 'audio', attrs: { src: uploaded.src, name: uploaded.name } };
  }
  if (mimeType === 'application/pdf') {
    return { type: 'pdf', attrs: { src: uploaded.src, name: uploaded.name } };
  }
  return { type: 'fileAttachment', attrs: { src: uploaded.src, name: uploaded.name } };
}

/**
 * Collaborative Tiptap editor.
 *
 * Architecture:
 *  * the Yjs document is the canonical state; Tiptap is only a view on it
 *  * one Yjs document per Exocortex document (never one per workspace)
 *  * `y-indexeddb` keeps edits while offline and replays them after reconnect
 *  * the connection is authorized with a short-lived, per-document ticket; the
 *    session cookie is never handed to the collaboration server
 *  * all extensions come from `@exocortex/editor`; no schema is defined here
 */
export function CollaborativeEditor({
  workspaceId,
  documentId,
  documentTitle,
  currentUser,
  access,
  breadcrumb,
}: CollaborativeEditorProps) {
  const t = useTranslations('editor.surface');
  const { connection, error, synced, ready, retry } = useCollaborationConnection({
    documentId,
    documentTitle,
    currentUser,
  });

  if (error !== null) {
    return <ErrorState title={t('unavailable')} description={error} onRetry={retry} />;
  }
  // `ready`, not just `connection`: an editor built over a document that has
  // not arrived yet leaves an empty paragraph behind on every visit. See
  // `CollaborationConnectionState.ready`.
  if (connection === null || !ready) {
    return <LoadingState label={t('connecting')} variant="skeleton" rows={5} />;
  }

  return (
    <EditorSurface
      key={documentId}
      workspaceId={workspaceId}
      documentId={documentId}
      connection={connection}
      access={access}
      synced={synced}
      currentUser={currentUser}
      breadcrumb={breadcrumb}
    />
  );
}

interface EditorSurfaceProps {
  workspaceId: string;
  documentId: string;
  connection: Connection;
  access: 'read' | 'write';
  synced: boolean;
  currentUser: { id: string; name: string };
  breadcrumb: readonly BreadcrumbCrumb[];
}

/**
 * Creates the Tiptap instance, and nothing else.
 *
 * Split out twice over. From `CollaborativeEditor`, so the editor is built only
 * once the Yjs document exists — creating it earlier produces a document that is
 * later replaced, the classic source of hydration and duplicate-content bugs.
 *
 * And from `EditorChrome`, because **every render of this component reconfigures
 * the editor**: Tiptap re-applies its options after each render, which makes
 * ProseMirror rebuild every plugin view. A rebuilt plugin view drops an open
 * suggestion menu on the floor, and while the user types the save indicator alone
 * would trigger that twice per burst. So this component holds no state, reads no
 * query and subscribes to nothing; all of that lives in the chrome below.
 */
function EditorSurface({
  workspaceId,
  documentId,
  connection,
  access,
  synced,
  currentUser,
  breadcrumb,
}: EditorSurfaceProps) {
  const t = useTranslations('editor.surface');
  const tNodeViews = useTranslations('editor.nodeViews');
  // The words of the node views `packages/editor` draws itself.
  const words = useEditorWords();
  // The PDF viewer runs in a React root of its own and needs the language
  // handed over (see `attachmentMediaInfoResolverFor`).
  const locale = useLocale();
  const messages = useMessages();
  const timeZone = useTimeZone();
  // Read once when the editor is built; `SpellcheckSync` carries later changes.
  const spellcheckNow = useLatest(useSpellcheckAttributes());
  // Read on every match, so switching it needs no rebuild (issue #380).
  const symbolShortcutsNow = useLatest(useSymbolShortcutsPreference().enabled);
  const mediaInfo = React.useMemo(
    () => attachmentMediaInfoResolverFor({ locale, messages, timeZone }),
    [locale, messages, timeZone],
  );
  // One catalog for the slash menu, the turn-into menu and the block menu, with
  // the block names in the reader's language.
  const catalog = useLocalizedBlockCatalog();

  /*
   * The suggestion plugins must exist before the editor and must never be
   * recreated. They only detect and handle keys; the menus render from the plugin
   * state (see `suggestion-menu.tsx`).
   */
  const slashKeyboard = React.useMemo(() => createSlashKeyboard(), []);
  const mentionKeyboard = React.useMemo(() => createMentionKeyboard(), []);
  const emojiKeyboard = React.useMemo(() => createEmojiShortcodeKeyboard(), []);
  const slashExtension = React.useMemo(() => createSlashExtension(slashKeyboard), [slashKeyboard]);
  const mentionExtension = React.useMemo(
    () => createMentionExtension(mentionKeyboard),
    [mentionKeyboard],
  );
  const emojiExtension = React.useMemo(
    () => createEmojiShortcodeExtension(emojiKeyboard),
    [emojiKeyboard],
  );
  // Marks the blocks that carry an open comment thread. Stateless and stable,
  // like the suggestion plugins above: which blocks are marked is pushed in
  // from `CommentMarkers` in the chrome, never read here. Rebuilt only when
  // the language changes, like the editor itself.
  const commentMarkers = React.useMemo(
    () => createCommentMarkers((count) => tNodeViews('commentCount', { count })),
    [tNodeViews],
  );
  // Marks the `[[Titel]]` references whose target does not exist. Same shape as
  // the comment markers: stateless here, fed from `WikiLinkMarkers` in the
  // chrome.
  const wikiLinkMarkers = React.useMemo(() => createWikiLinkMarkers(), []);
  // Marks the blocks a write from outside the editor just changed (issue
  // #112). Stateless too: `AgentEditMarkers` in the chrome feeds it from the
  // document's socket.
  const agentEditMarkers = React.useMemo(() => createAgentEditMarkers(), []);
  // A pasted address of this deployment becomes a page reference (issue
  // #276). The page is asked for as this reader, through the same cache entry
  // the page view uses, so a page they cannot open stays an address.
  const queryClient = useQueryClient();
  const untitledPage = t('untitledPage');
  const pageAddressPaste = React.useMemo(
    () =>
      PageAddressPaste.configure({
        workspaceId,
        documentId,
        origin: () => window.location.origin,
        untitled: untitledPage,
        lookup: async (targetId) => {
          const page = await queryClient.fetchQuery({
            queryKey: queryKeys.document(targetId),
            queryFn: () => apiRequest<DocumentDetail>(`/api/documents/${targetId}`),
            staleTime: 30_000,
          });
          return page.archivedAt === null ? page : null;
        },
      }),
    [documentId, queryClient, untitledPage, workspaceId],
  );
  // Any other pasted web address shows its page's title once the API has
  // read it (issue #322); `Strg + Z` gives the bare address back.
  const lookupLinkTitle = useLinkTitleLookup(workspaceId);
  const webAddressPaste = React.useMemo(
    () =>
      WebAddressPaste.configure({
        origin: () => window.location.origin,
        lookup: lookupLinkTitle,
      }),
    [lookupLinkTitle],
  );

  /**
   * Dropped and pasted files. Kept here rather than in the chrome because the
   * handler is part of the editor configuration; failures are reported through the
   * bridge-free callback below.
   */
  const [uploadError, setUploadError] = React.useState<string | null>(null);

  // Handed to `EditorChrome` below, which keeps it up to date; see
  // `database-embed-context.tsx` for why this needs to be a ref rather than a
  // plain context value.
  const askDatabaseEmbedRef = React.useRef<AskDatabaseEmbed | null>(null);
  const DatabaseEmbedView = React.useCallback(
    (props: NodeViewProps) => <DatabaseEmbedNodeView {...props} workspaceId={workspaceId} />,
    [workspaceId],
  );

  // The transclusion block reuses the page picker of `pageLink` below, so it
  // needs no ref of its own -- only its own node view (issue #78).
  const TransclusionView = React.useCallback(
    (props: NodeViewProps) => (
      <TransclusionNodeView {...props} workspaceId={workspaceId} documentId={documentId} />
    ),
    [documentId, workspaceId],
  );

  // Same arrangement for the query block (issue #74).
  const askSavedQueryEmbedRef = React.useRef<AskSavedQueryEmbed | null>(null);
  const SavedQueryView = React.useCallback(
    (props: NodeViewProps) => <SavedQueryNodeView {...props} workspaceId={workspaceId} />,
    [workspaceId],
  );

  // Same pattern, for following a link; see `follow-link-context.tsx`.
  const followLinkRef = React.useRef<FollowLink | null>(null);
  // And once more, so a placed page link can be re-targeted; see
  // `page-link-context.tsx`.
  const askPageLinkRef = React.useRef<AskPageLink | null>(null);
  const PageLinkView = React.useCallback(
    (props: NodeViewProps) => <PageLinkNodeView {...props} workspaceId={workspaceId} />,
    [workspaceId],
  );

  // Files on their way, with how far they got (issue #272).
  const { uploads, track } = useEditorUploads();

  const insertFiles = React.useCallback(
    async (instance: Editor, files: File[], pos: number): Promise<void> => {
      let insertAt = pos;
      for (const file of files) {
        const uploaded = await track(
          file.name,
          (signal, onProgress) =>
            uploadAttachment({ workspaceId, documentId, file, signal, onProgress }),
          () => setUploadError(t('uploadFailed')),
        );
        if (uploaded === null) continue;
        instance.chain().focus().insertContentAt(insertAt, mediaNodeFor(file.type, uploaded)).run();
        // Each inserted block shifts the following ones; append after the last.
        insertAt = instance.state.selection.to;
      }
    },
    [documentId, t, track, workspaceId],
  );

  // Two strings in the editor's own options. They are in the dependency list
  // below, so a change of language rebuilds the editor once; they are
  // constant otherwise, which is what that list requires.
  const placeholder = t('placeholder');
  const contentLabel = t('contentLabel');

  const editor = useEditor(
    {
      // Rendering on the server would produce markup that differs from the
      // collaborative document.
      immediatelyRender: false,
      editable: access === 'write',
      extensions: buildEditorExtensions({
        // Lets the file and PDF blocks show what is inside them. The editor
        // package knows no routes, so the API side is injected here.
        mediaInfo,
        words,
        // Four nodes whose schema lives in `packages/editor` and whose drawing
        // cannot: a database, a saved query, a transcluded fragment (ADR-045,
        // read here as this reader) and a link to a page with its resolution
        // state. Handed to the canonical extension rather than added beside it
        // -- `Node.extend({ addNodeView })` in `additionalExtensions` left two
        // copies of each registered, which is what Tiptap was warning about
        // and what ran every input rule and keyboard shortcut twice (#114).
        // The two live views break out of the measure on ProseMirror's own
        // element, and keep their controls' clicks (issue #404).
        nodeViews: {
          ...liveViewRenderers(DatabaseEmbedView, SavedQueryView),
          transclusion: ReactNodeViewRenderer(TransclusionView),
          pageLink: ReactNodeViewRenderer(PageLinkView),
        },
        additionalExtensions: [
          Collaboration.configure({
            document: connection.ydoc,
            field: YJS_DOCUMENT_FIELD,
          }),
          CollaborationCaret.configure({
            provider: connection.provider,
            user: { name: currentUser.name, color: presenceColor(currentUser.id) },
            render: renderCaret,
            selectionRender: renderCaretSelection,
          }),
          // The hint in the empty line being written in, and only there
          // (issue #227). Not Tiptap's `Placeholder`: that one left the hint
          // behind in lines the caret had passed.
          LinePlaceholder.configure({ placeholder }),
          slashExtension,
          mentionExtension,
          emojiExtension,
          commentMarkers,
          wikiLinkMarkers,
          agentEditMarkers,
          pageAddressPaste,
          webAddressPaste,
          // A peer requirement of the drag handle: dragging selects a whole node
          // range. Without it the handle is registered but never becomes visible,
          // because the plugin cannot resolve a range to grab. The wrapper keeps
          // Shift+Arrow for text selection (issue #251).
          BlockNodeRange,
          // A frame drawn in the margin selects the blocks beside it as that
          // same block range (issue #270). Only a mouse draws one.
          BlockMarquee,
          // Keeps the line being written in off the bottom edge, with the
          // room past the end of the page that `globals.css` gives it
          // (issue #281).
          WritingRoom,
          // The reader's place survives a change of the page's width: the
          // end stays the end, the caret or the top block stays put (#344).
          ReadingPointKeeper,
          // A short line in the left margin beside the block the caret is in
          // (issue #238). Only while writing; `ActiveBlockMarkerSync` in the
          // chrome switches it off for a reader who chose that.
          ActiveBlockMarker,
          // `spellcheck` and `lang` from the reader's setting (issue #294):
          // present from the first frame (#364), changes handed in by
          // `SpellcheckSync` in the chrome.
          Spellcheck.configure({
            initial: () => ({
              enabled: spellcheckNow.current.spellCheck,
              lang: spellcheckNow.current.lang,
            }),
          }),
          // `(/)` becomes ✅ as the bracket closes, Strg + Z brings it back
          // (issue #380), unless the reader switched it off.
          SymbolShortcuts.configure({ enabled: () => symbolShortcutsNow.current }),
          // Drag-and-drop and paste. The block type is chosen from the MIME type,
          // so dropping a video produces a player and not a broken image.
          FileHandler.configure({
            allowedMimeTypes: [...ALLOWED_ATTACHMENT_MIME_TYPES],
            onDrop: (instance, files, pos) => {
              void insertFiles(instance, files, pos);
            },
            onPaste: (instance, files) => {
              void insertFiles(instance, files, instance.state.selection.from);
            },
          }),
        ],
      }),
      editorProps: {
        attributes: {
          // `exocortex-editor-canvas` marks the page's own editor, as opposed
          // to the read-only one a transclusion renders inside a block: it is
          // the one whose hover area reaches into the gutter (`globals.css`).
          class: 'exocortex-editor exocortex-editor-canvas',
          'data-testid': 'editor-surface',
          'aria-label': contentLabel,
        },
        handleClickOn: (view, _pos, node, _nodePos, event) =>
          followFromEvent(view, node, event, followLinkRef),
        // Keyboard activation (Enter on a focused link) fires a click with
        // `detail === 0` and never reaches `handleClickOn`, which is wired to
        // mousedown/mouseup.
        handleDOMEvents: {
          click: (view, event) =>
            event.detail === 0 ? followFromEvent(view, null, event, followLinkRef) : false,
          // Middle click fires `auxclick`, never `click`, so `handleClickOn`
          // never sees it. Without this a middle click on a link inside a
          // `contenteditable` does nothing at all (issue #29). No node is
          // available here; the DOM anchor carries everything needed.
          auxclick: (view, event) =>
            event.button === 1 ? followFromEvent(view, null, event, followLinkRef) : false,
          pointerdown: notePointerType,
          // Stops the middle button from starting autoscroll (or pasting the
          // X11 selection) on the link the `auxclick` above is about to open.
          mousedown: (_view, event) => {
            const element = event.target instanceof HTMLElement ? event.target : null;
            if (event.button !== 1 || element?.closest('a') == null) return false;
            event.preventDefault();
            // Not handled: ProseMirror still gets to place the selection.
            return false;
          },
        },
      },
    },
    // `followLinkRef` is a stable ref and `followFromEvent` a module function:
    // neither belongs here. Adding either would rebuild every plugin view on
    // every render, exactly what this component exists to avoid (see above).
    [
      connection.ydoc,
      connection.provider,
      access,
      slashExtension,
      mentionExtension,
      emojiExtension,
      commentMarkers,
      wikiLinkMarkers,
      agentEditMarkers,
      pageAddressPaste,
      webAddressPaste,
      placeholder,
      contentLabel,
      words,
      mediaInfo,
    ],
  );

  return (
    <div
      className="relative flex-1"
      {...{ [BREADCRUMB_PATH_ATTRIBUTE]: JSON.stringify(breadcrumb) }}
    >
      {!synced ? (
        <p className="absolute top-0 right-0 text-xs text-muted-foreground" role="status">
          {t('syncing')}
        </p>
      ) : null}
      <DatabaseEmbedPromptContext.Provider value={askDatabaseEmbedRef}>
        <SavedQueryEmbedPromptContext.Provider value={askSavedQueryEmbedRef}>
          <PageLinkPromptContext.Provider value={askPageLinkRef}>
            <FollowLinkContext.Provider value={followLinkRef}>
              <ImageLightboxArea>
                <EditorContent editor={editor} className="exocortex-editor" />
              </ImageLightboxArea>
            </FollowLinkContext.Provider>
          </PageLinkPromptContext.Provider>
        </SavedQueryEmbedPromptContext.Provider>
      </DatabaseEmbedPromptContext.Provider>
      <EditorUploadList uploads={uploads} />
      {uploadError === null ? null : (
        <p className="mt-2 text-xs text-destructive-text" role="alert">
          {uploadError}
        </p>
      )}
      {editor === null || access !== 'write' ? null : (
        <PaletteFileUpload editor={editor} insertFiles={insertFiles} />
      )}
      {editor === null ? null : (
        <EditorChrome
          editor={editor}
          provider={connection.provider}
          workspaceId={workspaceId}
          documentId={documentId}
          currentUser={currentUser}
          catalog={catalog}
          slashKeyboard={slashKeyboard}
          mentionKeyboard={mentionKeyboard}
          emojiKeyboard={emojiKeyboard}
          editable={access === 'write'}
          askDatabaseEmbedRef={askDatabaseEmbedRef}
          askSavedQueryEmbedRef={askSavedQueryEmbedRef}
          askPageLinkRef={askPageLinkRef}
          followLinkRef={followLinkRef}
        />
      )}
    </div>
  );
}

interface EditorChromeProps {
  editor: Editor;
  provider: Connection['provider'];
  workspaceId: string;
  documentId: string;
  currentUser: { id: string; name: string };
  catalog: readonly BlockCatalogEntry[];
  slashKeyboard: SuggestionKeyboard;
  mentionKeyboard: SuggestionKeyboard;
  emojiKeyboard: SuggestionKeyboard;
  editable: boolean;
  askDatabaseEmbedRef: React.RefObject<AskDatabaseEmbed | null>;
  askSavedQueryEmbedRef: React.RefObject<AskSavedQueryEmbed | null>;
  askPageLinkRef: React.RefObject<AskPageLink | null>;
  followLinkRef: React.RefObject<FollowLink | null>;
}

/**
 * Everything around the editor that owns state: menus, toolbars, prompts.
 *
 * It re-renders freely — on every selection change, on every presence update, on
 * every save tick — precisely because `EditorSurface` above must not.
 */
function EditorChrome({
  editor,
  provider,
  workspaceId,
  documentId,
  currentUser,
  catalog,
  slashKeyboard,
  mentionKeyboard,
  emojiKeyboard,
  editable,
  askDatabaseEmbedRef,
  askSavedQueryEmbedRef,
  askPageLinkRef,
  followLinkRef,
}: EditorChromeProps) {
  /*
   * Mention sources, both from data the shell already holds so that typing `@`
   * costs no request: the sidebar's page tree from the cache, and the people
   * who are in this document right now from the presence state. The tree names
   * no database rows (issue #221); the menu asks the search for those.
   */
  const tree = useDocumentTree(workspaceId, { rows: 'count' });
  const { state: session } = useDocumentSession();
  const mentionPages = React.useMemo(() => flattenTree(tree.data?.nodes ?? []), [tree.data]);
  const mentionUsers = React.useMemo(
    () =>
      [
        { id: currentUser.id, name: currentUser.name },
        ...session.presence
          .filter((user: PresenceUser) => !user.self)
          .map((user: PresenceUser) => ({ id: String(user.clientId), name: user.name })),
      ].filter((user, index, all) => all.findIndex((other) => other.name === user.name) === index),
    [currentUser.id, currentUser.name, session.presence],
  );

  const prompt = useBlockPrompt({ workspaceId, documentId });
  // The slash menu's entries: the blocks, then the selection toolbar's
  // functions for the caret (issue #382), whose menus `menu.element` holds.
  const menu = useSlashInlineActions({ editor, workspaceId, documentId, catalog });
  const linkNavigation = useLinkNavigation({ workspaceId });
  // Asked before a table or another compound block is thrown away (issue #91).
  // It belongs here, not in the toolbars: they unmount when the text loses focus.
  const destructive = useDestructiveConfirmDialog();
  const imageEdit = useImageEditDialog(editor);

  // Lets the database embed node view reopen this same picker ("Datenbank
  // wechseln") through the ref `EditorSurface` handed down; see
  // `database-embed-context.tsx`.
  React.useEffect(() => {
    askDatabaseEmbedRef.current = async () => {
      const raw = await prompt.ask('database');
      return raw === null ? null : (JSON.parse(raw) as DatabaseEmbedSelection);
    };
  }, [askDatabaseEmbedRef, prompt]);

  // And for the query block, so "Suche wechseln" reaches the same picker.
  React.useEffect(() => {
    askSavedQueryEmbedRef.current = async () => {
      const raw = await prompt.ask('saved-query');
      return raw === null ? null : (JSON.parse(raw) as SavedQueryEmbedSelection);
    };
  }, [askSavedQueryEmbedRef, prompt]);

  // The same bridge for the page picker, so the `pageLink` node view can
  // re-target a link that is already placed ("Seite ändern") instead of the
  // block having to be deleted and made again; see `page-link-context.tsx`.
  React.useEffect(() => {
    askPageLinkRef.current = async (currentTitle: string) => {
      const raw = await prompt.ask('page', currentTitle);
      return raw === null ? null : (JSON.parse(raw) as PageLinkSelection);
    };
  }, [askPageLinkRef, prompt]);

  // Same bridge for following a link, read by the click handler in
  // `editorProps` and by the `pageLink` node view; see `follow-link-context.tsx`.
  React.useEffect(() => {
    followLinkRef.current = linkNavigation.follow;
  }, [followLinkRef, linkNavigation.follow]);

  /**
   * Entries that need a value (an uploaded file, a formula) cannot collect it
   * themselves: `packages/editor` has no UI. The catalog declares what it needs,
   * this asks for it, and the entry runs with the answer.
   */
  const runEntry = React.useCallback(
    (entry: BlockCatalogEntry): void => {
      if (entry.prompt === 'none') {
        entry.run(editor);
        return;
      }
      void prompt.ask(entry.prompt).then((value) => {
        if (value === null) return;
        entry.run(editor, value);
      });
    },
    [editor, prompt],
  );

  // The link menus (caret, hover, selection) live here, beside the editor
  // content rather than under it, and their "Öffnen" follows a link through
  // the same ref; without the provider here it found none and did nothing
  // (issue #352).
  return (
    <FollowLinkContext.Provider value={followLinkRef}>
      {editable ? (
        <DestructiveConfirmProvider value={destructive.confirm}>
          <SelectionToolbar
            editor={editor}
            catalog={catalog}
            documentId={documentId}
            workspaceId={workspaceId}
          />
          <CodeBlockToolbar editor={editor} />
          <CalloutMenu editor={editor} />
          <TableToolbar editor={editor} />
          <ImageEditProvider value={imageEdit.open}>
            <ImageMenu editor={editor} />
          </ImageEditProvider>
          <BlockHandle editor={editor} catalog={catalog} />
          {/* Renders nothing: it hands the reader's choice to the line beside
              the caret's block (#238). */}
          <ActiveBlockMarkerSync editor={editor} />
          <SpellcheckSync editor={editor} />
          {menu.element}
          {destructive.element}
          {imageEdit.element}
        </DestructiveConfirmProvider>
      ) : null}
      {/* Outside the editable branch: on a page this reader may not change,
          the menu at a link still opens and copies it (issue #293). */}
      <LinkBubble editor={editor} workspaceId={workspaceId} />
      {/* Renders nothing: the code blocks' line numbers follow the reader's
          setting on a page they only read as well (issue #321). */}
      <CodeLineNumbersSync editor={editor} />
      <SlashMenu editor={editor} keyboard={slashKeyboard} catalog={menu.items} execute={runEntry} />
      <MentionMenu
        editor={editor}
        keyboard={mentionKeyboard}
        workspaceId={workspaceId}
        pages={mentionPages}
        users={mentionUsers}
      />
      <EmojiShortcodeMenu editor={editor} keyboard={emojiKeyboard} />
      {/* Renders nothing: it keeps the comment markers in the text in step with
          the panel, in both directions. Read-only pages get them too — a marker
          is a pointer to a discussion, not an editing affordance. */}
      <CommentMarkers editor={editor} documentId={documentId} />
      {/* Renders nothing: it offers what is marked to the AI chat (#249), on
          read-only pages too, where the bubble menu is not there. */}
      <AiSelectionReporter editor={editor} documentId={documentId} />
      {/* Renders nothing: it offers this page to the chat as the place an
          answer can be inserted (#308), as read-only where it is. */}
      <AnswerInsertTarget editor={editor} documentId={documentId} editable={editable} />
      {/* Renders nothing either: it tells the text which of its `[[Titel]]`
          references point at a page that exists (issue #24). */}
      <WikiLinkMarkers editor={editor} workspaceId={workspaceId} />
      {/* Renders nothing: it marks what an agent just changed, and who (#112). */}
      <AgentEditMarkers editor={editor} provider={provider} documentId={documentId} />
      {/* Draws into the document area beside the scroll container, not here,
          and only on a long page (issue #194). */}
      <PageOutline editor={editor} />
      {/* The same area's other floating controls: to the end of a long page
          and back to its start (issue #292). */}
      <PageJumps editor={editor} />
      {prompt.element}
      {linkNavigation.element}
    </FollowLinkContext.Provider>
  );
}
