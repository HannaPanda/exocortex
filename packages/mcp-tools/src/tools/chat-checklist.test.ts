import { describe, expect, it } from 'vitest';

import { type ExocortexApiClient } from '../client.js';
import { ToolInputValidationError } from '../tool.js';

import { chatChecklistTool } from './chat-checklist.js';

const client: ExocortexApiClient = {
  request() {
    throw new Error('The checklist calls no route');
  },
  upload() {
    throw new Error('The checklist uploads nothing');
  },
};

describe('exo_chat_checklist (issue #275)', () => {
  it('answers with the list as it stands, so a changed list is never a repeat', async () => {
    const first = await chatChecklistTool.run(client, {
      steps: [{ text: 'Seiten suchen', status: 'doing' }, { text: 'Zusammenfassen' }],
    });
    expect(first.isError).toBeUndefined();
    expect(first.text).toContain('0 von 2 erledigt');
    expect(first.text).toContain('[>] Seiten suchen');
    expect(first.text).toContain('[ ] Zusammenfassen');

    const second = await chatChecklistTool.run(client, {
      steps: [
        { text: 'Seiten suchen', status: 'done' },
        { text: 'Zusammenfassen', status: 'doing' },
      ],
    });
    expect(second.text).toContain('1 von 2 erledigt');
    expect(second.text).not.toBe(first.text);
  });

  it('refuses an empty list or one of more than twelve steps', async () => {
    await expect(chatChecklistTool.run(client, { steps: [] })).rejects.toBeInstanceOf(
      ToolInputValidationError,
    );
    await expect(
      chatChecklistTool.run(client, {
        steps: Array.from({ length: 13 }, (_, index) => ({ text: `Schritt ${String(index)}` })),
      }),
    ).rejects.toBeInstanceOf(ToolInputValidationError);
  });

  it('is offered to every run of the built-in AI and changes nothing', () => {
    expect(chatChecklistTool.domain).toBe('core');
    expect(chatChecklistTool.surfaces).toEqual(['ai']);
    expect(chatChecklistTool.mutating).toBe(false);
  });
});
