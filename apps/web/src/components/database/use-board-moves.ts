'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

import { type DatabaseRow } from '@exocortex/contracts';

import { apiRequest } from '@/lib/api/client';
import { databaseQueryKeys } from '@/lib/api/database-queries';
import { refreshDatabaseRows } from '@/lib/api/database-rows-refresh';

import { applyCardMove, type CardMove, NO_VALUE_COLUMN } from './board-cards';

export interface BoardMoves {
  /** The rows with every move on its way already made. */
  rows: DatabaseRow[];
  move: (move: CardMove) => void;
  /** The last refused move, until the next one or until it is dismissed. */
  failure: { rowId: string; reason: string; inNewColumn: boolean } | null;
  dismissFailure: () => void;
}

/** The new value is stored and only the place in the order was refused. */
class PlaceRefusedError extends Error {}

/**
 * A board's moves, shown the moment a card is let go (issue #433).
 *
 * The moves on their way are laid over whatever the rows query holds rather
 * than written into its cache. A move can be two requests, and the realtime
 * event of the first makes the board read its rows again in between; an
 * answer written over the cache would show the card in its new column at its
 * old height for that moment. A move leaves the overlay once the rows have
 * been read after it, or at once when it is refused, which is the card going
 * back. When only the second request is refused, the card is in its new column
 * and stays there; the failure says that its place is not the chosen one.
 *
 * Both requests are the ordinary ones: the row's values, and the page move
 * that sets a row's place among its siblings (ADR-011). The moves of one
 * database run one after another, because each names a neighbour that the one
 * before it may just have put there.
 */
export function useBoardMoves(documentId: string, loaded: readonly DatabaseRow[]): BoardMoves {
  const client = useQueryClient();
  const [pending, setPending] = React.useState<readonly CardMove[]>([]);
  const [failure, setFailure] = React.useState<BoardMoves['failure']>(null);
  const settle = (move: CardMove): void =>
    setPending((moves) => moves.filter((entry) => entry !== move));

  const mutation = useMutation({
    scope: { id: `database-board-moves-${documentId}` },
    mutationFn: async ({ rowId, propertyId, columnId, place }: CardMove) => {
      if (columnId !== null) {
        await apiRequest(`/api/documents/${rowId}/values`, {
          method: 'PATCH',
          body: {
            values: [
              {
                propertyId,
                value: columnId === NO_VALUE_COLUMN ? null : columnId,
              },
            ],
          },
        });
      }
      if (place !== null) {
        await apiRequest(`/api/documents/${rowId}/move`, {
          method: 'POST',
          body: {
            parentId: documentId,
            ...(place.side === 'after'
              ? { afterSiblingId: place.rowId }
              : { beforeSiblingId: place.rowId }),
          },
        }).catch((error: unknown) => {
          if (columnId === null) throw error;
          throw new PlaceRefusedError(error instanceof Error ? error.message : String(error));
        });
      }
    },
    onError: (error, move) => {
      const inNewColumn = error instanceof PlaceRefusedError;
      // With the value stored the card stays until the rows have been read.
      if (!inNewColumn) settle(move);
      setFailure({ rowId: move.rowId, reason: error.message, inNewColumn });
    },
    onSettled: (_data, _error, move) => {
      void client.invalidateQueries({ queryKey: databaseQueryKeys.row(move.rowId) });
      // Not awaited: the next move is stored now, however long this one waits
      // for its refresh; until then the overlay shows both.
      void refreshDatabaseRows(client, documentId).then(() => settle(move));
    },
  });

  const rows = React.useMemo(
    () => pending.reduce<DatabaseRow[]>(applyCardMove, [...loaded]),
    [loaded, pending],
  );

  return {
    rows,
    move: (move) => {
      setFailure(null);
      setPending((moves) => [...moves, move]);
      mutation.mutate(move);
    },
    failure,
    dismissFailure: () => setFailure(null),
  };
}
