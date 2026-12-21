import { describe, expect, it } from 'vitest';

import { isApprovalAttention } from './attention';
import { CALL_APPROVAL_OPTIONS, callApprovalValues, canonicalJson } from './call-approvals';

/** The contract of a refused call laid before the person (issue #427, ADR-141). */

describe('canonicalJson', () => {
  it('writes the same call the same way, whatever order the keys came in', () => {
    expect(canonicalJson({ b: 1, a: { d: [{ y: 1, x: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[{"x":2,"y":1}]},"b":1}',
    );
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
    expect(canonicalJson({ text: 'Zeile\n"zwei"' })).toBe('{"text":"Zeile\\n\\"zwei\\""}');
  });
});

describe('callApprovalValues', () => {
  it('shows every value as plain text, markup included as it is', () => {
    expect(callApprovalValues('{"kg":72.4,"note":"<b>x</b>","tags":["a"]}')).toEqual([
      { name: 'kg', text: '72.4' },
      { name: 'note', text: '<b>x</b>' },
      { name: 'tags', text: '[\n  "a"\n]' },
    ]);
    expect(callApprovalValues('kein json')).toEqual([{ name: '', text: 'kein json' }]);
  });
});

describe('an approval of a call', () => {
  it('is an approval, which only a person answers', () => {
    expect(
      isApprovalAttention({ kind: 'approval', action: null, bound: true, workflow: false }),
    ).toBe(true);
    expect(CALL_APPROVAL_OPTIONS).toEqual(['execute', 'skip']);
  });
});
