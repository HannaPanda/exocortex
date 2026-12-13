import { describe, expect, it } from 'vitest';

import { toolCallEvent, turnPrompt } from './run-events';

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

describe('what a turn sent (issue #393)', () => {
  it('splits the request by part and keeps no text', () => {
    const prompt = turnPrompt(
      [
        { role: 'system', content: 'Regeln' },
        { role: 'user', content: 'Frage?' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'c1', name: 'exo_features', argumentsJson: '{}' }],
        },
        { role: 'tool', content: 'Antwort des Werkzeugs' },
      ],
      {
        offered: 2,
        schemaChars: 300,
        domains: ['core', 'external'],
        closedDomains: [],
        closedExternal: [],
        byDomain: [
          { domain: 'external', tools: 1, chars: 200 },
          { domain: 'core', tools: 1, chars: 100 },
        ],
      },
    );
    expect(prompt).toEqual({
      systemChars: 6,
      conversationChars:
        6 + JSON.stringify([{ id: 'c1', name: 'exo_features', argumentsJson: '{}' }]).length,
      toolResultChars: 21,
      toolSchemaChars: 300,
      toolsOffered: 2,
      toolSchemaDomains: [
        { domain: 'external', tools: 1, chars: 200 },
        { domain: 'core', tools: 1, chars: 100 },
      ],
    });
    expect(JSON.stringify(prompt)).not.toContain('Frage');
  });

  it('records nothing about tools for a run without them', () => {
    expect(turnPrompt([{ role: 'user', content: 'Hallo' }], null)).toMatchObject({
      toolSchemaChars: 0,
      toolsOffered: 0,
      toolSchemaDomains: [],
    });
  });
});
