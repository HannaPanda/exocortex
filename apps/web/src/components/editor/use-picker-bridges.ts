import * as React from 'react';

import { type BlockPromptController } from './block-prompt';
import { type AskDatabaseEmbed, type DatabaseEmbedSelection } from './database-embed-context';
import { type AskPageLink, type PageLinkSelection } from './page-link-context';
import {
  type AskSavedQueryEmbed,
  type SavedQueryEmbedSelection,
} from './saved-query-embed-context';

/**
 * Hands the block prompt's pickers to the node views above it, through the
 * refs `EditorSurface` holds: a placed block asks for its target again with
 * the picker that placed it.
 */
export function usePickerBridges(
  ask: BlockPromptController['ask'],
  {
    askDatabaseEmbedRef,
    askSavedQueryEmbedRef,
    askPageLinkRef,
  }: {
    askDatabaseEmbedRef: React.RefObject<AskDatabaseEmbed | null>;
    askSavedQueryEmbedRef: React.RefObject<AskSavedQueryEmbed | null>;
    askPageLinkRef: React.RefObject<AskPageLink | null>;
  },
): void {
  // Lets the database embed node view reopen this same picker ("Datenbank
  // wechseln") through the ref `EditorSurface` handed down; see
  // `database-embed-context.tsx`.
  React.useEffect(() => {
    askDatabaseEmbedRef.current = async () => {
      const raw = await ask('database');
      return raw === null ? null : (JSON.parse(raw) as DatabaseEmbedSelection);
    };
  }, [askDatabaseEmbedRef, ask]);

  // And for the query block, so "Suche wechseln" reaches the same picker.
  React.useEffect(() => {
    askSavedQueryEmbedRef.current = async () => {
      const raw = await ask('saved-query');
      return raw === null ? null : (JSON.parse(raw) as SavedQueryEmbedSelection);
    };
  }, [askSavedQueryEmbedRef, ask]);

  // The same bridge for the page picker, so the `pageLink` node view can
  // re-target a link that is already placed ("Seite ändern") instead of the
  // block having to be deleted and made again; see `page-link-context.tsx`.
  React.useEffect(() => {
    askPageLinkRef.current = async (currentTitle: string) => {
      const raw = await ask('page', currentTitle);
      return raw === null ? null : (JSON.parse(raw) as PageLinkSelection);
    };
  }, [askPageLinkRef, ask]);
}
