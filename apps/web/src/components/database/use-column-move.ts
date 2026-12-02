import { type DatabaseProperty, type DatabaseView } from '@exocortex/contracts';

import { useReorderDatabaseProperty, useUpdateDatabaseView } from '@/lib/api/database-queries';

import {
  columnMoveAfter,
  hasOwnColumnOrder,
  moveColumnInView,
  type MoveDirection,
} from './table-columns';

/**
 * Moving a column one step, through whichever order actually decides this view.
 *
 * Two routes, one gesture: a view that has its own column order (hiding a
 * column writes one) is rewritten in place, and a view that has none follows
 * the database's property order, so the property itself moves. Picking the
 * wrong one of the two is not a failure anybody would see -- the click would
 * simply do nothing -- which is why the choice is made here and not by the
 * reader.
 */
export function useColumnMove(documentId: string, view: DatabaseView, columns: DatabaseProperty[]) {
  const reorderProperty = useReorderDatabaseProperty(documentId);
  const updateView = useUpdateDatabaseView(documentId);
  const ownOrder = hasOwnColumnOrder(view);

  const can = (propertyId: string, direction: MoveDirection): boolean =>
    ownOrder
      ? moveColumnInView(view, columns, propertyId, direction) !== null
      : columnMoveAfter(columns, propertyId, direction) !== null;

  const run = (propertyId: string, direction: MoveDirection): void => {
    if (ownOrder) {
      const visibleProperties = moveColumnInView(view, columns, propertyId, direction);
      if (visibleProperties === null) return;
      updateView.mutate({ viewId: view.id, request: { config: { visibleProperties } } });
      return;
    }
    const target = columnMoveAfter(columns, propertyId, direction);
    if (target === null) return;
    reorderProperty.mutate({ propertyId, request: target });
  };

  return { can, run };
}
