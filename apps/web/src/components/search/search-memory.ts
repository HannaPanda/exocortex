import * as React from 'react';

import { type SavedQueryDefinition, savedQueryDefinitionSchema } from '@exocortex/contracts';

/**
 * What the search area remembers for the way back (issue #298).
 *
 * Per tab, in `sessionStorage`: going back to a search (the browser's button,
 * the mouse's back key) finds the words, the filters and the hit opened last
 * where they were, and a new tab starts empty. Not `localStorage`, because a
 * question from last week waiting in a fresh tab is the stale answer the
 * palette refuses to show for the same reason; not the URL alone, because a
 * whole definition is too much to carry in an address somebody copies.
 */
export interface SearchMemory {
  /** The question of an unsaved search; `null` for a stored one, which the server holds. */
  definition: SavedQueryDefinition | null;
  /** The hit clicked last, shown marked when the reader comes back. */
  lastOpenedId: string | null;
}

const PREFIX = 'exocortex.search.';

const EMPTY: SearchMemory = { definition: null, lastOpenedId: null };

/** The storage key: the search area of one workspace, or one stored search. */
export function searchMemoryKey(workspaceId: string, savedQueryId: string | undefined): string {
  return savedQueryId === undefined ? `area:${workspaceId}` : `saved:${savedQueryId}`;
}

export function readSearchMemory(key: string): SearchMemory {
  try {
    const raw = window.sessionStorage.getItem(`${PREFIX}${key}`);
    if (raw === null) return EMPTY;
    const value = JSON.parse(raw) as { definition?: unknown; lastOpenedId?: unknown };
    // Parsed again rather than trusted: a definition stored before a field
    // was added gets its default instead of breaking the page.
    const definition = savedQueryDefinitionSchema.safeParse(value.definition);
    return {
      definition: definition.success ? definition.data : null,
      lastOpenedId: typeof value.lastOpenedId === 'string' ? value.lastOpenedId : null,
    };
  } catch {
    return EMPTY;
  }
}

export function writeSearchMemory(key: string, memory: SearchMemory): void {
  try {
    window.sessionStorage.setItem(`${PREFIX}${key}`, JSON.stringify(memory));
  } catch {
    // A full or refused storage costs the way back, nothing else.
  }
}

/** `useSyncExternalStore` with nothing to watch: only the browser/server split is asked. */
function subscribeToNothing(): () => void {
  return () => undefined;
}

/**
 * The search area's memory as a hook: restores once the page runs in the
 * browser (`sessionStorage` does not exist while the server renders, and
 * reading it during hydration would disagree with that render), keeps it
 * current, and mirrors the words into `?q=` so the history entry the reader
 * returns to names the question being asked now. Words carried in from the
 * palette win over a different remembered question.
 */
export function useSearchMemory(input: {
  workspaceId: string;
  savedQueryId: string | undefined;
  carried: string | null;
  definition: SavedQueryDefinition;
  setDefinition: (definition: SavedQueryDefinition) => void;
}): { lastOpenedId: string | null; markOpened: (documentId: string) => void } {
  const { workspaceId, savedQueryId, carried, definition, setDefinition } = input;
  const memoryKey = searchMemoryKey(workspaceId, savedQueryId);
  const inBrowser = React.useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );
  const [lastOpenedId, setLastOpenedId] = React.useState<string | null>(null);
  const [restoredFor, setRestoredFor] = React.useState<string | null>(null);
  if (inBrowser && restoredFor !== memoryKey) {
    setRestoredFor(memoryKey);
    const memory = readSearchMemory(memoryKey);
    const remembered = memory.definition;
    const agrees = carried === null || carried.trim() === (remembered?.text ?? '').trim();
    if (savedQueryId === undefined && remembered !== null && agrees) setDefinition(remembered);
    setLastOpenedId(memory.lastOpenedId);
  }

  const kept = savedQueryId === undefined ? definition : null;
  React.useEffect(() => {
    if (restoredFor !== memoryKey) return;
    writeSearchMemory(memoryKey, { definition: kept, lastOpenedId });
    if (kept === null) return;
    const url = new URL(window.location.href);
    const text = kept.text?.trim() ?? '';
    if ((url.searchParams.get('q') ?? '') === text) return;
    if (text.length === 0) url.searchParams.delete('q');
    else url.searchParams.set('q', text);
    window.history.replaceState(window.history.state, '', url);
  }, [kept, lastOpenedId, memoryKey, restoredFor]);

  const markOpened = React.useCallback(
    (documentId: string): void => {
      // Written at once rather than by the effect: the click navigates away,
      // and the effect of the next render may never run.
      setLastOpenedId(documentId);
      writeSearchMemory(memoryKey, { definition: kept, lastOpenedId: documentId });
    },
    [kept, memoryKey],
  );

  return { lastOpenedId, markOpened };
}
