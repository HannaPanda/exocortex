import { describe, expect, it } from 'vitest';

import { type PrismaClient } from '@exocortex/database';

import { resolveRunWriteMode, writeModeMessage } from './write-mode';

describe('writeModeMessage', () => {
  it('names the reporting tools in every restricted mode on a work item (issue #144)', () => {
    for (const mode of ['read_only', 'propose'] as const) {
      const content = writeModeMessage(mode, true)?.content ?? '';
      expect(content).toContain('exo_work_item_update');
      expect(content).toContain('nur im Chat');
    }
    expect(writeModeMessage('direct', true)).toBeNull();
  });

  it('leaves them out where there is no work item to report on (issue #146)', () => {
    for (const mode of ['read_only', 'propose'] as const) {
      const content = writeModeMessage(mode, false)?.content ?? '';
      expect(content).not.toContain('exo_work_item_update');
      expect(content.length).toBeGreaterThan(0);
    }
  });
});

describe('resolveRunWriteMode', () => {
  const prisma = {} as PrismaClient;
  const settings = { 'ai.writeMode': 'direct' } as const;

  it('holds a run to the ceiling the API wrote onto it (issue #434)', async () => {
    const mode = await resolveRunWriteMode({
      prisma,
      run: { workItemId: null, writeMode: 'PROPOSE' },
      settings,
    });
    expect(mode).toBe('propose');
  });

  it('never loosens a stricter setting with that ceiling', async () => {
    const mode = await resolveRunWriteMode({
      prisma,
      run: { workItemId: null, writeMode: 'PROPOSE' },
      settings: { 'ai.writeMode': 'read_only' },
    });
    expect(mode).toBe('read_only');
  });

  it('leaves a chat run without a ceiling to the setting', async () => {
    const mode = await resolveRunWriteMode({
      prisma,
      run: { workItemId: null, writeMode: null },
      settings,
    });
    expect(mode).toBe('direct');
  });
});
