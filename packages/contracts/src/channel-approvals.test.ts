import { describe, expect, it } from 'vitest';

import { channelApprovalButtonOptions, isChannelApprovalCallbackData } from './channels';

/** Which approvals a Telegram notice offers as buttons (issue #211, ADR-137). */

const approval = {
  status: 'OPEN',
  kind: 'APPROVAL',
  action: 'Seite veröffentlichen',
  subjectKind: null,
  workflow: false,
  options: [
    { id: 'yes', label: 'Ja' },
    { id: 'no', label: 'Nein' },
  ],
  noteMode: 'OPTIONAL',
} as const;

describe('channelApprovalButtonOptions', () => {
  it('offers the options of an open approval that needs no words', () => {
    expect(channelApprovalButtonOptions(approval)).toEqual(approval.options);
    expect(
      channelApprovalButtonOptions({ ...approval, subjectKind: 'pages', noteMode: 'none' }),
    ).toHaveLength(2);
    expect(
      channelApprovalButtonOptions({
        ...approval,
        kind: 'approval',
        workflow: true,
        options: [
          { id: 'approve', label: null },
          { id: 'reject', label: null },
        ],
      }).map((option) => option.id),
    ).toEqual(['approve', 'reject']);
    // A refused call laid before the person (issue #427): its two answers.
    expect(
      channelApprovalButtonOptions({
        ...approval,
        subjectKind: 'call',
        noteMode: 'NONE',
        options: [
          { id: 'execute', label: null },
          { id: 'skip', label: null },
        ],
      }).map((option) => option.id),
    ).toEqual(['execute', 'skip']);
  });

  it('offers nothing for a changeset, a required note, no options, a question or a settled item', () => {
    expect(channelApprovalButtonOptions({ ...approval, subjectKind: 'changeset' })).toEqual([]);
    expect(channelApprovalButtonOptions({ ...approval, noteMode: 'REQUIRED' })).toEqual([]);
    expect(channelApprovalButtonOptions({ ...approval, options: [] })).toEqual([]);
    expect(channelApprovalButtonOptions({ ...approval, kind: 'DECISION', action: null })).toEqual(
      [],
    );
    expect(channelApprovalButtonOptions({ ...approval, status: 'RESOLVED' })).toEqual([]);
  });

  it('counts a decision that names an action as an approval, the cautious side', () => {
    expect(channelApprovalButtonOptions({ ...approval, kind: 'DECISION' })).toHaveLength(2);
  });
});

describe('isChannelApprovalCallbackData', () => {
  it('takes exactly the prefix and 43 base64url characters', () => {
    expect(isChannelApprovalCallbackData(`a1:${'A'.repeat(43)}`)).toBe(true);
    expect(isChannelApprovalCallbackData(`a1:${'A'.repeat(42)}`)).toBe(false);
    expect(isChannelApprovalCallbackData(`a2:${'A'.repeat(43)}`)).toBe(false);
    expect(isChannelApprovalCallbackData(`a1:${'+'.repeat(43)}`)).toBe(false);
  });
});
