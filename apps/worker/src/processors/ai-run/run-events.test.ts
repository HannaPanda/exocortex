import { describe, expect, it } from 'vitest';

import { toolCallEvent } from './run-events';

const outcome = { text: 'ok', isError: false, refused: false };

describe('the tool call event (issue #191)', () => {
  it('keeps the page a call read, so the map can replay it', () => {
    const event = toolCallEvent({
      iteration: 1,
      toolName: 'exo_page_read',
      target: null,
      subject: 'document:abcdefgh12',
      result: outcome,
      skipped: false,
    });
    expect(event.kind).toBe('tool_call');
    expect(event.data).toMatchObject({ target: null, subject: 'document:abcdefgh12' });
  });

  it('leaves the field out for a call about no page', () => {
    const event = toolCallEvent({
      iteration: 1,
      toolName: 'exo_search',
      target: null,
      subject: null,
      result: outcome,
      skipped: false,
    });
    expect(event.data).not.toHaveProperty('subject');
  });
});
