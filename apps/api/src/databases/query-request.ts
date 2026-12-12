import { z } from 'zod';

import {
  type DatabaseFilterGroup,
  databaseFilterGroupSchema,
  type DatabaseSort,
  databaseSortSchema,
  EMPTY_DATABASE_FILTER_GROUP,
  type QueryDatabaseRowsRequest,
} from '@exocortex/contracts';
import type { DatabaseQueryScope, PrismaClient } from '@exocortex/database';

import { AppError } from '../common/app-error';

import { type ChoiceOptions, resolveQueryFilters, resolveQuerySorts } from './value-resolution';

const sortsArraySchema = z.array(databaseSortSchema);

/**
 * The filters and sorts one query runs with: the request's own, with every
 * column and choice it names by name resolved to ids (issue #383), and the
 * saved view's when it names one, which are ids already.
 */
export async function resolveQueryRequest(input: {
  prisma: PrismaClient;
  collectionDocumentId: string;
  scope: DatabaseQueryScope;
  options: ChoiceOptions;
  request: QueryDatabaseRowsRequest;
}): Promise<{ filters: DatabaseFilterGroup; sorts: DatabaseSort[] }> {
  const { request } = input;
  const ownFilters =
    request.filters === undefined
      ? undefined
      : resolveQueryFilters(input.scope, input.options, request.filters);
  const ownSorts =
    request.sorts === undefined ? undefined : resolveQuerySorts(input.scope, request.sorts);

  if (request.viewId !== undefined) {
    const view = await input.prisma.databaseView.findUnique({ where: { id: request.viewId } });
    if (view === null || view.documentId !== input.collectionDocumentId) {
      throw AppError.notFound('Database view');
    }
    // Re-parsed rather than cast: see the comment on `toResponse` in
    // database-views.service.ts.
    const viewFilters = databaseFilterGroupSchema.parse(view.filters);
    return {
      // Inline filters narrow the view, they never replace it: the caller
      // that names a view gets the view's rows, and may ask for fewer of
      // them (a calendar asking for one week). Both groups are nested under
      // one `and` so a saved `or` group keeps its own combinator, and an
      // empty group compiles to `TRUE` rather than to nothing.
      filters:
        ownFilters === undefined
          ? viewFilters
          : { combinator: 'and', conditions: [viewFilters, ownFilters] },
      // Sorts are not additive: a view's order is the order, and a second
      // list appended to it would only ever break ties that the first list
      // already decided.
      sorts: sortsArraySchema.parse(view.sorts),
    };
  }
  return {
    filters: ownFilters ?? EMPTY_DATABASE_FILTER_GROUP,
    sorts: ownSorts ?? [],
  };
}
