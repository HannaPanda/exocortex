import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  aiCellFingerprint,
  aiCellKey,
  appointmentFingerprint,
  contentDigest,
  fileFingerprint,
  type StoredValue,
} from './foreign-marks';

/**
 * How a mark is bound to its content (issue #430): a fingerprint of exactly
 * what a run reads, which changes whenever that does and never otherwise.
 */

const FILE = {
  id: 'att_0000000001',
  storageKey: 'ws/att_0000000001/brief.pdf',
  textDigest: contentDigest('Sehr geehrte Frau Muster'),
  descriptionDigest: contentDigest(null),
};

function value(overrides: Partial<StoredValue> = {}): StoredValue {
  return {
    propertyId: 'prop_0000000001',
    textValue: 'Raum 4',
    numberValue: null,
    boolValue: null,
    dateValue: null,
    dateEndValue: null,
    dateAllDay: null,
    jsonValue: null,
    ...overrides,
  };
}

describe('contentDigest', () => {
  it('is the SHA-256 of the UTF-8 bytes, and a dash for no text', () => {
    expect(contentDigest('Grüße')).toBe(
      createHash('sha256').update(Buffer.from('Grüße', 'utf8')).digest('hex'),
    );
    expect(contentDigest(null)).toBe('-');
    expect(contentDigest('')).not.toBe(contentDigest(null));
  });
});

describe('fileFingerprint', () => {
  it('is stable for the same content and a hex SHA-256', () => {
    expect(fileFingerprint(FILE)).toBe(fileFingerprint({ ...FILE }));
    expect(fileFingerprint(FILE)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes with a new extraction or correction, a new description, the object and the row', () => {
    const base = fileFingerprint(FILE);
    expect(
      fileFingerprint({ ...FILE, textDigest: contentDigest('Sehr geehrte Frau Muster.') }),
    ).not.toBe(base);
    expect(fileFingerprint({ ...FILE, descriptionDigest: contentDigest('Ein Brief.') })).not.toBe(
      base,
    );
    expect(fileFingerprint({ ...FILE, storageKey: 'ws/other.pdf' })).not.toBe(base);
    expect(fileFingerprint({ ...FILE, id: 'att_0000000002' })).not.toBe(base);
  });

  it('does not let text and description stand in for each other', () => {
    const swapped = {
      ...FILE,
      textDigest: FILE.descriptionDigest,
      descriptionDigest: FILE.textDigest,
    };
    expect(fileFingerprint(swapped)).not.toBe(fileFingerprint(FILE));
  });
});

describe('appointmentFingerprint', () => {
  const row = {
    rowId: 'row_0000000001',
    title: 'Abstimmung',
    values: [
      value(),
      value({ propertyId: 'prop_0000000002', dateValue: '2027-01-04T09:00:00.000Z' }),
    ],
  };

  it('does not depend on the order the values were read in', () => {
    expect(appointmentFingerprint(row)).toBe(
      appointmentFingerprint({ ...row, values: [...row.values].reverse() }),
    );
  });

  it('changes with the title, any value and a new version of the appointment', () => {
    const base = appointmentFingerprint(row);
    expect(appointmentFingerprint({ ...row, title: 'Abstimmung!' })).not.toBe(base);
    expect(
      appointmentFingerprint({ ...row, values: [value({ textValue: 'Raum 5' }), row.values[1]!] }),
    ).not.toBe(base);
    expect(
      appointmentFingerprint({
        ...row,
        values: [
          row.values[0]!,
          value({ propertyId: 'prop_0000000002', dateValue: '2027-01-11T09:00:00.000Z' }),
        ],
      }),
    ).not.toBe(base);
    expect(appointmentFingerprint({ ...row, values: row.values.slice(0, 1) })).not.toBe(base);
  });

  it('reads a JSON value with its keys in any order as the same value', () => {
    const a = appointmentFingerprint({ ...row, values: [value({ jsonValue: { a: 1, b: 2 } })] });
    const b = appointmentFingerprint({ ...row, values: [value({ jsonValue: { b: 2, a: 1 } })] });
    expect(a).toBe(b);
  });
});

describe('aiCellFingerprint', () => {
  const cell = {
    rowId: 'row_0000000001',
    propertyId: 'prop_0000000001',
    aiRunId: 'run_0000000001',
    value: value({ textValue: 'Zusammenfassung' }),
  };

  it('changes with a new value and with a new batch writing the same value', () => {
    const base = aiCellFingerprint(cell);
    expect(aiCellFingerprint({ ...cell, value: value({ textValue: 'Andere' }) })).not.toBe(base);
    expect(aiCellFingerprint({ ...cell, aiRunId: 'run_0000000002' })).not.toBe(base);
    expect(aiCellFingerprint({ ...cell })).toBe(base);
  });

  it('never equals the fingerprint of another kind over the same ids', () => {
    expect(aiCellFingerprint(cell)).not.toBe(
      appointmentFingerprint({ rowId: cell.rowId, title: '', values: [cell.value] }),
    );
    expect(aiCellKey('r', 'p')).toBe('r:p');
  });
});
