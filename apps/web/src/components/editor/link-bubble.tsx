'use client';

import { useQueryClient } from '@tanstack/react-query';
import { type Editor, useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  LinkIcon,
  PencilIcon,
  TypeIcon,
  UnlinkIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';

import { parseLinkHref } from '@exocortex/editor';
import {
  Button,
  Popover,
  PopoverContent,
  Toolbar,
  ToolbarButton,
  ToolbarSeparator,
} from '@exocortex/ui';

import { useLinkTitleLookup } from '@/lib/api/link-title-queries';
import { pageLinkQueryOptions } from '@/lib/api/page-link-queries';
import { useDocumentHrefs } from '@/lib/document-href-context';

import { useMountedView } from './code-block-toolbar';
import { FollowLinkContext } from './follow-link-context';
import { linkAddressFor } from './link-address';
import { type LinkAt, linkAtCaret, useLinkHover } from './link-hover';
import { displayValue, LinkMenu } from './link-menu';
import { pastedWebAddress } from './web-address-paste';

interface LinkBubbleProps {
  editor: Editor;
  /** Passed through to `LinkMenu`, whose page search reads this workspace's tree. */
  workspaceId: string;
}

/** How long "Kopiert" stands in the button before it says "Kopieren" again. */
const COPIED_MS = 2000;

type CopyState = 'idle' | 'copied' | 'failed';

/** Keeps the caret where it is when a button of the menu is pressed. */
const keepCaret = (event: React.MouseEvent): void => event.preventDefault();

/**
 * The menu at a link (issue #293): its address, open, copy, edit, remove.
 *
 * It comes in two ways and is the same bar both times:
 *
 * - at the caret, while the caret stands inside a link and nothing is
 *   selected (the arrow keys, a click with `Alt`, or a tap on a phone, which
 *   places the caret instead of following the link). `Tab` from the link goes
 *   into the bar, the arrow keys move in it, `Escape` goes back to the text;
 * - at a link the mouse rests on for a moment, wherever the caret is. That
 *   one moves no focus and closes when the pointer leaves, on typing and on
 *   any change to the page, so it is never in the way of reading or writing.
 *
 * A click still follows the link as before (Strg-click into a new tab), so
 * the menu adds a way and takes none. "Öffnen" goes through the same
 * `follow` the click handler in `collaborative-editor.tsx` uses, via
 * `FollowLinkContext`; "Bearbeiten" from the hover menu puts the caret into
 * the link and opens the same `LinkMenu` the caret's bar opens.
 *
 * Never overlaps `SelectionToolbar`: that one only shows for `from !== to`
 * (`selection-toolbar.tsx`), this one only for `from === to`.
 */
export function LinkBubble({ editor, workspaceId }: LinkBubbleProps) {
  const t = useTranslations('editor.linkBubble');
  const view = useMountedView(editor);
  const toolbarRef = React.useRef<HTMLDivElement>(null);
  const [editRequest, setEditRequest] = React.useState(0);
  const hover = useLinkHover(editor, view);
  const actions = useLinkActions(editor, workspaceId);

  const currentCaretLink = useEditorState({
    editor,
    selector: ({ editor: instance }) => linkAtCaret(instance.state),
  });
  // The bar stays mounted once it has been shown (the bubble hides it), so
  // the link editor inside it is there when the hover menu asks for it.
  const [caretLink, setCaretLink] = React.useState<LinkAt | null>(null);
  // Compared by value: the selector hands out a new object on every read.
  if (currentCaretLink !== null && !sameLink(currentCaretLink, caretLink)) {
    setCaretLink(currentCaretLink);
  }

  // `Tab` in a link goes into its menu. Registered after ProseMirror's own
  // handler, so anything that already took the key (a list item sinking) wins.
  React.useEffect(() => {
    if (view === null) return undefined;
    const tab = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }
      if (event.defaultPrevented || !editor.isEditable) return;
      if (linkAtCaret(editor.state) === null) return;
      const first = toolbarRef.current?.querySelector<HTMLElement>('button');
      if (first === undefined || first === null) return;
      event.preventDefault();
      first.focus();
    };
    view.dom.addEventListener('keydown', tab);
    return () => view.dom.removeEventListener('keydown', tab);
  }, [view, editor]);

  /** From the hover menu: the caret into the link, then the caret bar's editor. */
  const editFromHover = (link: LinkAt): void => {
    hover.close();
    const inside = link.to - link.from >= 2 ? link.from + 1 : link.from;
    editor.chain().focus().setTextSelection(inside).run();
    // One frame for the caret's bar to stand at the link, so the editor
    // opens against its button rather than where the bar was before.
    window.requestAnimationFrame(() => setEditRequest((count) => count + 1));
  };

  const hovered = hover.hovered;

  return (
    <>
      <BubbleMenu
        editor={editor}
        options={{ placement: 'bottom', offset: 6 }}
        // Over the block handle and the caret's line, like the selection toolbar (#363).
        className="z-50"
        shouldShow={({ editor: instance, state }) =>
          instance.isEditable && linkAtCaret(state) !== null
        }
      >
        {/* The wrapper holds the ref: `Toolbar` keeps its own for re-registering
            its items once it is in the document. */}
        <div ref={toolbarRef}>
          {caretLink === null ? null : (
            <LinkToolbar
              t={t}
              testId="link-bubble"
              link={caretLink}
              copyState={actions.copyState}
              onOpen={() => actions.open(caretLink)}
              onCopy={() => actions.copy(caretLink)}
              onRemove={() => editor.chain().focus().extendMarkRange('link').unsetLink().run()}
              words={actions.wordsFor(caretLink)}
              onWords={() => actions.switchWords(caretLink)}
              onEscape={() => editor.commands.focus()}
              edit={
                <LinkMenu
                  editor={editor}
                  workspaceId={workspaceId}
                  openRequest={editRequest}
                  trigger={
                    <ToolbarButton
                      render={<Button variant="ghost" size="sm" data-testid="link-bubble-edit" />}
                    >
                      <PencilIcon /> {t('edit')}
                    </ToolbarButton>
                  }
                />
              }
            />
          )}
        </div>
      </BubbleMenu>

      <Popover
        open={hovered !== null}
        onOpenChange={(next) => {
          if (!next) hover.close();
        }}
      >
        <PopoverContent
          anchor={hovered?.anchor}
          align="start"
          initialFocus={false}
          finalFocus={false}
          className="border-0 bg-transparent p-0 shadow-none"
          onPointerEnter={hover.keepOpen}
          onPointerLeave={hover.leave}
        >
          {hovered === null ? null : (
            <LinkToolbar
              t={t}
              testId="link-hover-menu"
              link={hovered}
              copyState={actions.copyState}
              onOpen={() => {
                hover.close();
                actions.open(hovered);
              }}
              onCopy={() => actions.copy(hovered)}
              onRemove={
                editor.isEditable
                  ? () => {
                      hover.close();
                      actions.removeAt(hovered);
                    }
                  : null
              }
              words={actions.wordsFor(hovered)}
              onWords={() => actions.switchWords(hovered)}
              onEscape={hover.close}
              edit={
                editor.isEditable ? (
                  <ToolbarButton
                    render={
                      <Button
                        variant="ghost"
                        size="sm"
                        data-testid="link-bubble-edit"
                        onMouseDown={keepCaret}
                        onClick={() => editFromHover(hovered)}
                      />
                    }
                  >
                    <PencilIcon /> {t('edit')}
                  </ToolbarButton>
                ) : null
              }
            />
          )}
        </PopoverContent>
      </Popover>
    </>
  );
}

function sameLink(a: LinkAt, b: LinkAt | null): boolean {
  return (
    b !== null &&
    a.href === b.href &&
    a.documentId === b.documentId &&
    a.from === b.from &&
    a.to === b.to
  );
}

interface LinkToolbarProps {
  t: ReturnType<typeof useTranslations<'editor.linkBubble'>>;
  testId: string;
  link: LinkAt;
  copyState: CopyState;
  onOpen: () => void;
  onCopy: () => void;
  /** `null` where the reader may not change the page. */
  onRemove: (() => void) | null;
  /** What the words button offers for this link, `null` for no button. */
  words: LinkWords | null;
  onWords: () => void;
  onEscape: () => void;
  edit: React.ReactNode;
}

/** The one bar both ways into the menu show. */
function LinkToolbar({
  t,
  testId,
  link,
  copyState,
  onOpen,
  onCopy,
  onRemove,
  words,
  onWords,
  onEscape,
  edit,
}: LinkToolbarProps) {
  const copyLabel =
    copyState === 'copied' ? t('copied') : copyState === 'failed' ? t('copyFailed') : t('copy');
  return (
    <Toolbar
      aria-label={t('label')}
      data-testid={testId}
      // On a phone the buttons go onto a second line instead of past the edge.
      className="max-w-[calc(100vw-2rem)] flex-wrap"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onEscape();
      }}
    >
      <span
        data-testid="link-bubble-target"
        title={displayValue(link.href)}
        className="max-w-48 truncate px-2 text-xs text-muted-foreground"
      >
        {displayValue(link.href)}
      </span>

      <ToolbarSeparator />

      <ToolbarButton
        render={
          <Button
            variant="ghost"
            size="sm"
            data-testid="link-bubble-open"
            onMouseDown={keepCaret}
            onClick={onOpen}
          />
        }
      >
        <ExternalLinkIcon /> {t('open')}
      </ToolbarButton>

      <ToolbarButton
        render={
          <Button
            variant="ghost"
            size="sm"
            data-testid="link-bubble-copy"
            data-state={copyState}
            onMouseDown={keepCaret}
            onClick={onCopy}
          />
        }
      >
        {copyState === 'copied' ? <CheckIcon /> : <CopyIcon />}
        <span aria-live="polite">{copyLabel}</span>
      </ToolbarButton>

      {edit}

      {words === null ? null : (
        <ToolbarButton
          render={
            <Button
              variant="ghost"
              size="sm"
              data-testid="link-bubble-words"
              data-state={words}
              disabled={words === 'loading'}
              onMouseDown={keepCaret}
              onClick={onWords}
            />
          }
        >
          {words === 'address' ? <LinkIcon /> : <TypeIcon />}
          <span aria-live="polite">{t(WORDS_LABEL[words])}</span>
        </ToolbarButton>
      )}

      {onRemove === null ? null : (
        <ToolbarButton
          render={
            <Button
              variant="ghost"
              size="sm"
              data-testid="link-bubble-remove"
              onMouseDown={keepCaret}
              onClick={onRemove}
            />
          }
        >
          <UnlinkIcon /> {t('remove')}
        </ToolbarButton>
      )}
    </Toolbar>
  );
}

/**
 * What the words button of a web link offers (issue #322): its page's title
 * while the link reads as its address, the address once it reads otherwise.
 * `loading` while the title is read, `none` when there was none to read.
 */
type LinkWords = 'title' | 'address' | 'loading' | 'none';

const WORDS_LABEL = {
  title: 'useTitle',
  address: 'useAddress',
  loading: 'titleLoading',
  none: 'noTitle',
} as const;

/** The words a link stands on, as the document holds them now. */
function wordsOf(editor: Editor, link: LinkAt): string {
  const size = editor.state.doc.content.size;
  if (link.from < 0 || link.to > size || link.from >= link.to) return '';
  return editor.state.doc.textBetween(link.from, link.to);
}

/** Open, copy, remove and reword, for a link wherever the menu stands. */
function useLinkActions(editor: Editor, workspaceId: string) {
  const followLinkRef = React.useContext(FollowLinkContext);
  const queryClient = useQueryClient();
  const hrefs = useDocumentHrefs();
  const [copyState, setCopyState] = React.useState<CopyState>('idle');
  const lookupTitle = useLinkTitleLookup(workspaceId);
  const [titleState, setTitleState] = React.useState<{
    href: string;
    state: 'loading' | 'none';
  } | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const settle = (next: CopyState): void => {
    setCopyState(next);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopyState('idle'), COPIED_MS);
  };

  const targetOf = (link: LinkAt) => {
    const parsed = parseLinkHref(link.href);
    return parsed.kind === 'wiki' ? { ...parsed, documentId: link.documentId } : parsed;
  };

  // An explicit "Öffnen" while editing must not take the editor away: a
  // target that leaves the application gets its own tab (`follow` decides
  // that, issue #381), an internal one is a normal in-app navigation.
  const open = (link: LinkAt): void => {
    const target = targetOf(link);
    if (target.kind === 'unknown') return;
    followLinkRef?.current?.(target, { download: false, newTab: false });
  };

  const copy = (link: LinkAt): void => {
    const target = targetOf(link);
    const context = {
      origin: window.location.origin,
      pathname: window.location.pathname,
      pageHref: (documentId: string) => hrefs.href(workspaceId, documentId),
    };
    // A reference without an identity is looked up the way following it
    // would; exactly one page is an address, anything else stays `[[Titel]]`.
    const resolved: Promise<string | null> =
      target.kind === 'wiki' && (target.documentId ?? null) === null
        ? queryClient
            .fetchQuery(pageLinkQueryOptions(workspaceId, { title: target.title }))
            .then((response) => (response.matches.length === 1 ? response.matches[0]?.id : null))
            .catch(() => null)
            .then((id) => linkAddressFor(target, context, id ?? null))
        : Promise.resolve(linkAddressFor(target, context));
    resolved
      .then((address) => {
        if (address === null) throw new Error('no address');
        return window.navigator.clipboard.writeText(address);
      })
      // A clipboard the browser refuses is said out loud: a confirmation
      // that never comes reads as "it worked".
      .then(
        () => settle('copied'),
        () => settle('failed'),
      );
  };

  /** Takes the link off its text without moving the caret or the focus. */
  const removeAt = (link: LinkAt): void => {
    const type = editor.schema.marks.link;
    if (type === undefined) return;
    editor
      .chain()
      .command(({ tr }) => {
        tr.removeMark(link.from, link.to, type);
        return true;
      })
      .run();
  };

  /** `null` where the link is not a web address of another site, or the page cannot change. */
  const wordsFor = (link: LinkAt): LinkWords | null => {
    if (!editor.isEditable || link.documentId !== null) return null;
    if (pastedWebAddress(link.href, window.location.origin) === null) return null;
    if (wordsOf(editor, link) !== link.href) return 'address';
    return titleState?.href === link.href ? titleState.state : 'title';
  };

  /**
   * Writes the link's words anew, keeping the link and every other mark on
   * them, as one step `Strg + Z` takes back. Only while the link still
   * stands where and as it was asked about.
   */
  const rewordAt = (link: LinkAt, words: string): void => {
    const type = editor.schema.marks.link;
    if (type === undefined || words.length === 0) return;
    editor
      .chain()
      .command(({ tr, state }) => {
        if (link.to > state.doc.content.size) return false;
        const mark = type.isInSet(state.doc.resolve(link.from + 1).marks());
        if (mark?.attrs.href !== link.href) return false;
        tr.replaceWith(
          link.from,
          link.to,
          state.schema.text(words, state.doc.resolve(link.from + 1).marks()),
        );
        return true;
      })
      .run();
  };

  const switchWords = (link: LinkAt): void => {
    const offer = wordsFor(link);
    if (offer === 'address') {
      rewordAt(link, link.href);
      return;
    }
    if (offer !== 'title' && offer !== 'none') return;
    setTitleState({ href: link.href, state: 'loading' });
    void lookupTitle(link.href).then((title) => {
      if (title === null || title === link.href || wordsOf(editor, link) !== link.href) {
        setTitleState({ href: link.href, state: 'none' });
        return;
      }
      setTitleState(null);
      rewordAt(link, title);
    });
  };

  return { open, copy, removeAt, copyState, wordsFor, switchWords };
}
