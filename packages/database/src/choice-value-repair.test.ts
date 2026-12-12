import { describe, expect, it } from 'vitest';

import { planChoiceRepair } from './choice-value-repair';

const OPTIONS = [
  { id: 'opt_seen_0000001', label: 'Gesehen' },
  { id: 'opt_open_0000001', label: 'Offen' },
  { id: 'opt_open_0000002', label: 'offen ' },
];

describe('planChoiceRepair (issue #383)', () => {
  it('leaves option ids and empty cells alone', () => {
    expect(
      planChoiceRepair({ type: 'SELECT', textValue: 'opt_seen_0000001', jsonValue: null }, OPTIONS),
    ).toEqual({ status: 'valid' });
    expect(planChoiceRepair({ type: 'SELECT', textValue: null, jsonValue: null }, OPTIONS)).toEqual(
      { status: 'valid' },
    );
    expect(
      planChoiceRepair({ type: 'MULTI_SELECT', textValue: null, jsonValue: [] }, OPTIONS),
    ).toEqual({ status: 'valid' });
  });

  it('turns a label that reads as one option into its id, and empty text into null', () => {
    expect(
      planChoiceRepair({ type: 'SELECT', textValue: 'gesehen', jsonValue: null }, OPTIONS),
    ).toMatchObject({ status: 'repairable', next: { textValue: 'opt_seen_0000001' } });
    expect(
      planChoiceRepair({ type: 'SELECT', textValue: ' ', jsonValue: null }, OPTIONS),
    ).toMatchObject({ status: 'repairable', next: { textValue: null } });
  });

  it('never resolves a shared label or an unknown one', () => {
    expect(
      planChoiceRepair({ type: 'SELECT', textValue: 'OFFEN', jsonValue: null }, OPTIONS),
    ).toMatchObject({ status: 'unresolvable', ambiguous: 1, next: null });
    expect(
      planChoiceRepair({ type: 'SELECT', textValue: 'opt_gone_0000001', jsonValue: null }, OPTIONS),
    ).toMatchObject({ status: 'unresolvable', unknown: 1, next: null });
  });

  it('repairs what it can in a list and keeps the rest as it was', () => {
    expect(
      planChoiceRepair(
        {
          type: 'MULTI_SELECT',
          textValue: null,
          jsonValue: ['Gesehen', 'opt_seen_0000001', 'Später', 'opt_open_0000001'],
        },
        OPTIONS,
      ),
    ).toEqual({
      status: 'partly',
      resolved: 1,
      ambiguous: 0,
      unknown: 1,
      next: { jsonValue: ['opt_seen_0000001', 'Später', 'opt_open_0000001'] },
    });
  });

  it('is idempotent: a repaired value is valid', () => {
    const plan = planChoiceRepair(
      { type: 'MULTI_SELECT', textValue: null, jsonValue: ['gesehen'] },
      OPTIONS,
    );
    expect(plan).toMatchObject({ status: 'repairable' });
    const next = plan.status === 'valid' ? null : plan.next;
    expect(
      planChoiceRepair(
        {
          type: 'MULTI_SELECT',
          textValue: null,
          jsonValue: next !== null && 'jsonValue' in next ? next.jsonValue : null,
        },
        OPTIONS,
      ),
    ).toEqual({ status: 'valid' });
  });
});
