'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

import { type DatabaseRow } from '@exocortex/contracts';

import { apiRequest } from '@/lib/api/client';
import { databaseQueryKeys } from '@/lib/api/database-queries';

import { applyCardMove, type CardMove, NO_VALUE_COLUMN } from './board-cards';

export interface BoardMoves {
  /** The rows with every move on its way already made. */
  rows: DatabaseRow[];
  move: (move: CardMove) => void;
  /** The last refused move, until the next one or until it is dismissed. */
  failure: { rowId: string; reason: string } | null;
  dismissFailure: () => void;
}

/**
 * A board's moves, shown the moment a card is let go (issue #433).
 *
 * The moves on their way are laid over whatever the rows query holds rather
 * than written into its cache. A move can be two requests, and the realtime
 * event of the first makes the board read its rows again in between; an
 * answer written over the cache would show the card in its new column at its
 * old height for that moment. A move leaves the overlay once the rows have
 * been read after it, or at once when it is refused, which is the card going
 * back.
 *
 * Both requests are the ordinary ones: the row's values, and the page move
 * that sets a row's place among its siblings (ADR-011). The moves of one
 * database run one after another, because each names a neighbour that the one
 * before it may just have put there.
 */
export function useBoardMoves(
  documentId: string,
  groupPropertyId: string,
  loaded: readonly DatabaseRow[],
): BoardMoves {
  const client = useQueryClient();
  const [pending, setPending] = React.useState<readonly CardMove[]>([]);
  const [failure, setFailure] = React.useState<BoardMoves['failure']>(null);
  const settle = (move: CardMove): void =>
    setPending((moves) => moves.filter((entry) => entry !== move));

  const mutation = useMutation({
    scope: { id: `database-board-moves-${documentId}` },
    mutationFn: async ({ rowId, columnId, place }: CardMove) => {
      if (columnId !== null) {
        await apiRequest(`/api/documents/${rowId}/values`, {
          method: 'PATCH',
          body: {
            values: [
              {
                propertyId: groupPropertyId,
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
        });
      }
    },
    onError: (error, move) => {
      settle(move);
      setFailure({ rowId: move.rowId, reason: error.message });
    },
    onSettled: async (_data, _error, move) => {
      void client.invalidateQueries({ queryKey: databaseQueryKeys.row(move.rowId) });
      await client.invalidateQueries({ queryKey: ['database', documentId, 'rows'] });
      settle(move);
    },
  });

  const rows = React.useMemo(
    () =>
      pending.reduce<DatabaseRow[]>(
        (current, move) => applyCardMove(current, groupPropertyId, move),
        [...loaded],
      ),
    [groupPropertyId, loaded, pending],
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
