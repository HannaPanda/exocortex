import { describe, expect, it } from 'vitest';

import { CHECKLIST_TOOL, runChecklists } from './run-checklists';

function call(name: string, args: unknown, id = 'call-1') {
  return {
    id,
    type: 'function',
    function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
  };
}

describe('runChecklists (issue #275)', () => {
  it('keeps the newest list each run wrote, in transcript order', () => {
    const lists = runChecklists([
      { role: 'USER', runId: null, toolCalls: null },
      {
        role: 'ASSISTANT',
        runId: 'run-a',
        toolCalls: [call(CHECKLIST_TOOL, { steps: [{ text: 'Lesen' }, { text: 'Schreiben' }] })],
      },
      { role: 'TOOL', runId: 'run-a', toolCalls: null },
      {
        role: 'ASSISTANT',
        runId: 'run-a',
        toolCalls: [
          call('exo_page_read', { documentId: 'x' }),
          call(CHECKLIST_TOOL, {
            steps: [
              { text: 'Lesen', status: 'done' },
              { text: 'Schreiben', status: 'doing' },
            ],
          }),
        ],
      },
      {
        role: 'ASSISTANT',
        runId: 'run-b',
        toolCalls: [call(CHECKLIST_TOOL, { steps: [{ text: 'Eins', status: 'done' }] })],
      },
    ]);
    expect(lists).toEqual([
      {
        runId: 'run-a',
        steps: [
          { text: 'Lesen', status: 'done' },
          { text: 'Schreiben', status: 'doing' },
        ],
      },
      { runId: 'run-b', steps: [{ text: 'Eins', status: 'done' }] },
    ]);
  });

  it('skips a call whose arguments do not parse, keeping the list before it', () => {
    const lists = runChecklists([
      {
        role: 'ASSISTANT',
        runId: 'run-a',
        toolCalls: [call(CHECKLIST_TOOL, { steps: [{ text: 'Lesen' }] })],
      },
      { role: 'ASSISTANT', runId: 'run-a', toolCalls: [call(CHECKLIST_TOOL, '{"steps": [')] },
      { role: 'ASSISTANT', runId: 'run-a', toolCalls: [call(CHECKLIST_TOOL, { steps: [] })] },
      { role: 'ASSISTANT', runId: 'run-a', toolCalls: 'not a list' },
    ]);
    expect(lists).toEqual([{ runId: 'run-a', steps: [{ text: 'Lesen', status: 'open' }] }]);
  });

  it('reads nothing from a transcript without a checklist', () => {
    expect(
      runChecklists([
        { role: 'ASSISTANT', runId: 'run-a', toolCalls: [call('exo_search', { q: 'x' })] },
      ]),
    ).toEqual([]);
  });
});
