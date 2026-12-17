import { describe, expect, it } from 'vitest';

import { chunks, EXPORT_BATCH_SIZE, JsonArrayWriter, readInBatches } from './json-section';

/**
 * How a large category is read and written (issue #150, stage 4): in batches
 * by cursor, never all rows at once, and against the archive's byte budget
 * as it grows rather than after it has been read whole.
 */
describe('readInBatches', () => {
  it('asks batch after batch from the last id until a short one ends it', async () => {
    const all = Array.from({ length: EXPORT_BATCH_SIZE * 2 + 3 }, (_, index) => ({
      id: `r${String(index).padStart(5, '0')}`,
    }));
    const asked: (string | undefined)[] = [];
    const seen: number[] = [];
    for await (const rows of readInBatches(async (after) => {
      asked.push(after);
      const start = after === undefined ? 0 : all.findIndex((row) => row.id === after) + 1;
      return all.slice(start, start + EXPORT_BATCH_SIZE);
    })) {
      seen.push(rows.length);
    }
    expect(seen).toEqual([EXPORT_BATCH_SIZE, EXPORT_BATCH_SIZE, 3]);
    expect(asked).toEqual([
      undefined,
      all[EXPORT_BATCH_SIZE - 1]?.id,
      all[EXPORT_BATCH_SIZE * 2 - 1]?.id,
    ]);
  });

  it('asks once more after an exactly full batch and yields nothing for an empty one', async () => {
    let calls = 0;
    const batches: number[] = [];
    for await (const rows of readInBatches(
      async (after) => {
        calls += 1;
        return after === undefined
          ? Array.from({ length: EXPORT_BATCH_SIZE }, (_, index) => ({ key: `k${index}` }))
          : [];
      },
      (row) => row.key,
    )) {
      batches.push(rows.length);
    }
    expect(calls).toBe(2);
    expect(batches).toEqual([EXPORT_BATCH_SIZE]);
  });
});

describe('chunks', () => {
  it('slices a list into pieces no larger than the size', () => {
    expect([...chunks([1, 2, 3, 4, 5], 2)]).toEqual([[1, 2], [3, 4], [5]]);
    expect([...chunks([], 2)]).toEqual([]);
  });
});

describe('JsonArrayWriter', () => {
  it('writes valid JSON and counts its records', () => {
    const writer = new JsonArrayWriter(() => {});
    writer.push({ a: 1, text: 'zeile\nzwei' });
    writer.push({ b: [true, null] });
    expect(writer.count).toBe(2);
    expect(JSON.parse(writer.toBuffer().toString('utf8'))).toEqual([
      { a: 1, text: 'zeile\nzwei' },
      { b: [true, null] },
    ]);
  });

  it('writes an empty array for nothing', () => {
    expect(JSON.parse(new JsonArrayWriter(() => {}).toBuffer().toString('utf8'))).toEqual([]);
  });

  it('stops at the budget before the record that breaks it is kept', () => {
    let spent = 0;
    const writer = new JsonArrayWriter((bytes) => {
      spent += bytes;
      if (spent > 60) throw new Error('too large');
    });
    writer.push({ text: 'kurz' });
    expect(() => writer.push({ text: 'x'.repeat(100) })).toThrow('too large');
    expect(writer.count).toBe(1);
  });
});
