import { DATABASE_ROW_BATCH_MAX } from '@exocortex/contracts';

/** An action on many rows that stopped partway. */
export class RowBatchError extends Error {
  constructor(
    /** How many rows it had finished. */
    readonly done: number,
    /** The rows nothing happened to, in their order. */
    readonly left: readonly string[],
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'RowBatchError';
  }
}

/**
 * One request per hundred rows, one after another (issue #447): a view shows
 * more rows than the batch routes take at once. Each request is checked as a
 * whole; when a later one is refused, the rows of the earlier ones stay
 * changed, which is why the callers read the rows again either way, and why
 * the error says which rows are left.
 */
export async function inRowBatches<T>(
  rowIds: readonly string[],
  send: (rowIds: string[]) => Promise<T>,
): Promise<T[]> {
  const answers: T[] = [];
  for (let start = 0; start < rowIds.length; start += DATABASE_ROW_BATCH_MAX) {
    try {
      answers.push(await send(rowIds.slice(start, start + DATABASE_ROW_BATCH_MAX)));
    } catch (error) {
      throw new RowBatchError(start, rowIds.slice(start), error);
    }
  }
  return answers;
}
