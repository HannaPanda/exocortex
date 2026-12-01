'use client';

import * as React from 'react';

/**
 * A page open in an editor that can take an AI answer (issue #308).
 *
 * The editor registers itself; the chat finds the one for the page beside it.
 * `insert` writes into the editor's own transaction, so the text enters the
 * open Yjs session like typing does and Strg+Z takes it back (ADR-016).
 */
export interface PageInsertTarget {
  documentId: string;
  /** Whether the reader may change this page. A read-only share may not (ADR-092). */
  editable: boolean;
  /** Places the Markdown as page content; `false` when there was nothing to place. */
  insert: (markdown: string) => boolean;
}

interface PageInsertTargetsValue {
  targets: ReadonlyMap<string, PageInsertTarget>;
  register: (target: PageInsertTarget) => () => void;
}

const PageInsertTargetsContext = React.createContext<PageInsertTargetsValue | null>(null);

/**
 * The editors that can take an answer, by page.
 *
 * Lives in the shell beside `AiSelectionProvider` for the same reason: the
 * editor and the chat sit in different subtrees. Keyed by page, so a row
 * opened beside its database (issue #239) does not take the place of the page
 * the route is on; the chat asks for the route's page.
 */
export function PageInsertTargetsProvider({ children }: { children: React.ReactNode }) {
  const [targets, setTargets] = React.useState<ReadonlyMap<string, PageInsertTarget>>(
    () => new Map(),
  );

  const register = React.useCallback((target: PageInsertTarget) => {
    setTargets((previous) => new Map(previous).set(target.documentId, target));
    return () => {
      setTargets((previous) => {
        if (previous.get(target.documentId) !== target) return previous;
        const next = new Map(previous);
        next.delete(target.documentId);
        return next;
      });
    };
  }, []);

  const value = React.useMemo(() => ({ targets, register }), [targets, register]);
  return (
    <PageInsertTargetsContext.Provider value={value}>{children}</PageInsertTargetsContext.Provider>
  );
}

/** `null` outside the shell: an editor there has nobody to offer itself to. */
export function usePageInsertTargets(): PageInsertTargetsValue | null {
  return React.useContext(PageInsertTargetsContext);
}

/** What the chat around an answer knows about where it could go. */
export interface AnswerInsertContextValue {
  /** The page open beside the chat, or `null` for a chat without a page (#288). */
  documentId: string | null;
  /** Where a new page goes when no page is open: the chat's own workspace. */
  workspaceId: string;
  /** Title for a new page when the answer brings no heading of its own. */
  fallbackTitle: string;
}

const AnswerInsertContext = React.createContext<AnswerInsertContextValue | null>(null);

export function AnswerInsertProvider({
  value,
  children,
}: {
  value: AnswerInsertContextValue;
  children: React.ReactNode;
}) {
  return <AnswerInsertContext.Provider value={value}>{children}</AnswerInsertContext.Provider>;
}

/** `null` where a transcript is read without a chat beside a page (`/chats`). */
export function useAnswerInsertContext(): AnswerInsertContextValue | null {
  return React.useContext(AnswerInsertContext);
}

/**
 * What the insert button does for one situation, decided in one place so the
 * button and the palette command never disagree.
 */
export type AnswerInsertMode =
  | { kind: 'page'; target: PageInsertTarget }
  | { kind: 'newPage'; workspaceId: string }
  | { kind: 'readOnly' }
  | { kind: 'noText' };

export function answerInsertMode(
  context: AnswerInsertContextValue,
  targets: ReadonlyMap<string, PageInsertTarget>,
): AnswerInsertMode {
  if (context.documentId === null) return { kind: 'newPage', workspaceId: context.workspaceId };
  const target = targets.get(context.documentId);
  // A database, a project or a page still loading has no text to place into.
  if (target === undefined) return { kind: 'noText' };
  return target.editable ? { kind: 'page', target } : { kind: 'readOnly' };
}

/** The newest answer with words in it, or `null` when the chat has none yet. */
export function latestAnswer(
  messages: readonly { role: string; content: string }[],
): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'assistant' && message.content.trim().length > 0) return message.content;
  }
  return null;
}

/** A title for a page made from an answer that opens without a heading. */
export function titleForAnswer(markdown: string, fallback: string): string | undefined {
  // An answer opening with a heading names itself; the import takes that one.
  if (/^\s*#{1,6}\s+\S/.test(markdown)) return undefined;
  const trimmed = fallback.trim();
  return trimmed.length === 0 ? undefined : trimmed.slice(0, 200);
}
