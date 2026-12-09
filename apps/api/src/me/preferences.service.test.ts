import { describe, expect, it } from 'vitest';

import { type PrismaClient } from '@exocortex/database';

import { AppError } from '../common/app-error';

import { PreferencesService } from './preferences.service';

const ROW = {
  locale: 'de',
  chatScroll: 'FOLLOW',
  outlinePinned: 'COLUMN',
  outlineTransparency: 'NONE',
  outlineDodge: true,
  outlineHoverExpand: false,
  activeBlockMarker: true,
  activeBlockMarkerSpan: 'BLOCK',
  presenceDeviceType: true,
  chatDoneNotification: true,
  codeLineNumbers: 'HOVER',
  motion: 'SUBTLE',
  accent: 'AMBER',
  typingFocus: false,
  overviewUpcoming: true,
  overviewLayout: null as unknown,
  homeWorkspaceId: null as string | null,
  timeFormat: 'AUTO',
  timeZone: null as string | null,
  spellcheck: true,
  spellcheckLanguage: null as string | null,
  symbolShortcuts: true,
  chatModels: [] as string[],
};

/** The account row and the registry's enabled slugs, and nothing else. */
function service(enabled: readonly string[], memberOf: readonly string[] = []) {
  const row = { ...ROW };
  const reachable = new Set(memberOf);
  const writes: unknown[] = [];
  const prisma = {
    user: {
      findUnique: async () => row,
      update: async ({ data }: { data: Partial<typeof ROW> & Record<string, unknown> }) => {
        writes.push(data);
        Object.assign(row, data);
        return row;
      },
    },
    workspaceMember: {
      findFirst: async ({ where }: { where: { AND: [{ workspaceId: string }] } }) =>
        reachable.has(where.AND[0].workspaceId) ? { id: 'membership' } : null,
    },
    aiModel: {
      findMany: async ({ where }: { where: { slug: { in: string[] } } }) =>
        where.slug.in.filter((slug) => enabled.includes(slug)).map((slug) => ({ slug })),
    },
  } as unknown as PrismaClient;
  return { preferences: new PreferencesService(prisma), writes, reachable };
}

describe('PreferencesService home workspace (issue #369)', () => {
  it('stores a workspace the account is a member of and reads it back', async () => {
    const { preferences } = service([], ['ws-1']);
    const result = await preferences.update('user-1', { homeWorkspaceId: 'ws-1' });
    expect(result.homeWorkspaceId).toBe('ws-1');
  });

  it('refuses a workspace the account cannot reach and writes nothing', async () => {
    const { preferences, writes } = service([], ['ws-1']);
    const attempt = preferences.update('user-1', { homeWorkspaceId: 'ws-foreign' });
    await expect(attempt).rejects.toMatchObject({ code: 'not_found' });
    expect(writes).toEqual([]);
  });

  it('reads a workspace left since as null, so the logo falls back to the last used', async () => {
    const { preferences, reachable } = service([], ['ws-1']);
    await preferences.update('user-1', { homeWorkspaceId: 'ws-1' });
    reachable.delete('ws-1');
    expect((await preferences.get('user-1')).homeWorkspaceId).toBeNull();
  });

  it('clears the choice with null without asking for a membership', async () => {
    const { preferences } = service([], ['ws-1']);
    await preferences.update('user-1', { homeWorkspaceId: 'ws-1' });
    const result = await preferences.update('user-1', { homeWorkspaceId: null });
    expect(result.homeWorkspaceId).toBeNull();
  });
});

describe('PreferencesService chat models (issue #271)', () => {
  it('stores a list of offered models and reads it back', async () => {
    const { preferences } = service(['openai/gpt-5', 'anthropic/claude']);
    const result = await preferences.update('user-1', {
      chatModels: ['anthropic/claude', 'openai/gpt-5'],
    });
    expect(result.chatModels).toEqual(['anthropic/claude', 'openai/gpt-5']);
  });

  it('refuses a slug the registry does not offer, names it and writes nothing', async () => {
    const { preferences, writes } = service(['openai/gpt-5']);
    const attempt = preferences.update('user-1', { chatModels: ['openai/gpt-5', 'typo/model'] });
    await expect(attempt).rejects.toBeInstanceOf(AppError);
    await expect(attempt).rejects.toMatchObject({
      code: 'validation_failed',
      details: { unknownModels: ['typo/model'] },
    });
    expect(writes).toEqual([]);
  });

  it('clears the choice with an empty list without asking the registry', async () => {
    const { preferences } = service([]);
    const result = await preferences.update('user-1', { chatModels: [] });
    expect(result.chatModels).toEqual([]);
  });
});

describe('PreferencesService spell check (issue #294)', () => {
  it('follows the interface language until a language is chosen, and back', async () => {
    const { preferences } = service([]);
    expect((await preferences.get('user-1')).spellcheckLanguage).toBeNull();
    const chosen = await preferences.update('user-1', {
      spellcheck: false,
      spellcheckLanguage: 'de-CH',
    });
    expect(chosen).toMatchObject({ spellcheck: false, spellcheckLanguage: 'de-CH' });
    const cleared = await preferences.update('user-1', { spellcheckLanguage: null });
    expect(cleared).toMatchObject({ spellcheck: false, spellcheckLanguage: null });
  });
});

describe('PreferencesService symbol shortcuts (issue #380)', () => {
  it('reads the stored switch and changes only it', async () => {
    const { preferences } = service([]);
    expect((await preferences.get('user-1')).symbolShortcuts).toBe(true);
    const off = await preferences.update('user-1', { symbolShortcuts: false });
    expect(off).toMatchObject({ symbolShortcuts: false, spellcheck: true });
  });
});

describe('PreferencesService code line numbers (issue #321)', () => {
  it('reads hover by default and stores the wire spelling as the row enum', async () => {
    const { preferences, writes } = service([]);
    expect((await preferences.get('user-1')).codeLineNumbers).toBe('hover');
    const result = await preferences.update('user-1', { codeLineNumbers: 'always' });
    expect(writes).toEqual([{ codeLineNumbers: 'ALWAYS' }]);
    expect(result.codeLineNumbers).toBe('always');
  });
});

describe('PreferencesService accent (issue #371)', () => {
  it('reads amber by default and stores the wire spelling as the row enum', async () => {
    const { preferences, writes } = service([]);
    expect((await preferences.get('user-1')).accent).toBe('amber');
    const result = await preferences.update('user-1', { accent: 'violet' });
    expect(writes).toEqual([{ accent: 'VIOLET' }]);
    expect(result.accent).toBe('violet');
  });
});

describe('PreferencesService motion (issue #299)', () => {
  it('reads subtle by default and stores the wire spelling as the row enum', async () => {
    const { preferences, writes } = service([]);
    expect((await preferences.get('user-1')).motion).toBe('subtle');
    const result = await preferences.update('user-1', { motion: 'off' });
    expect(writes).toEqual([{ motion: 'OFF' }]);
    expect(result.motion).toBe('off');
  });

  it('keeps the focus mode off until it is switched on', async () => {
    const { preferences, writes } = service([]);
    expect((await preferences.get('user-1')).typingFocus).toBe(false);
    await preferences.update('user-1', { typingFocus: true });
    expect(writes).toEqual([{ typingFocus: true }]);
  });
});

describe('PreferencesService time zone (issue #328)', () => {
  it('follows the device until a zone is chosen, and back', async () => {
    const { preferences } = service([]);
    expect((await preferences.get('user-1')).timeZone).toBeNull();
    expect((await preferences.update('user-1', { timeZone: 'Asia/Tokyo' })).timeZone).toBe(
      'Asia/Tokyo',
    );
    expect((await preferences.update('user-1', { timeZone: null })).timeZone).toBeNull();
  });

  it('reads a stored zone the runtime no longer knows as the device', async () => {
    const { preferences } = service([]);
    await preferences.update('user-1', { timeZone: 'Mars/Olympus_Mons' });
    expect((await preferences.get('user-1')).timeZone).toBeNull();
  });
});

describe('PreferencesService start page layout (issue #375)', () => {
  it('reads the default for an account that never arranged anything', async () => {
    const { preferences } = service([]);
    const result = await preferences.get('user');
    expect(result.overviewLayout.width).toBe('narrow');
    expect(result.overviewLayout.blocks.map((entry) => entry.block)).toEqual([
      'recent',
      'upcoming',
      'chats',
      'attention',
      'databases',
      'sections',
    ]);
  });

  it('moves, resizes and widens without restating the rest', async () => {
    const { preferences } = service([]);
    const result = await preferences.update('user', {
      overviewLayout: {
        width: 'wide',
        order: ['sections'],
        blocks: [{ block: 'chats', size: 'full' }],
      },
    });
    expect(result.overviewLayout.width).toBe('wide');
    expect(result.overviewLayout.blocks[0]).toEqual({
      block: 'sections',
      size: 'full',
      hidden: false,
    });
    expect(result.overviewLayout.blocks.find((entry) => entry.block === 'chats')?.size).toBe(
      'full',
    );
    expect(result.overviewLayout.blocks).toHaveLength(6);
  });

  it('keeps one switch for "Demnächst fällig"', async () => {
    const { preferences, writes } = service([]);
    const hidden = await preferences.update('user', {
      overviewLayout: { blocks: [{ block: 'upcoming', hidden: true }] },
    });
    expect(hidden.overviewUpcoming).toBe(false);
    expect(hidden.overviewLayout.blocks.find((entry) => entry.block === 'upcoming')?.hidden).toBe(
      true,
    );
    const stored = writes.at(-1) as { overviewLayout: { blocks: { hidden: boolean }[] } };
    expect(stored.overviewLayout.blocks.every((entry) => !entry.hidden)).toBe(true);

    const shown = await preferences.update('user', { overviewUpcoming: true });
    expect(shown.overviewLayout.blocks.find((entry) => entry.block === 'upcoming')?.hidden).toBe(
      false,
    );
  });

  it('goes back to the default on null, the upcoming block included', async () => {
    const { preferences, writes } = service([]);
    await preferences.update('user', {
      overviewLayout: { width: 'full', blocks: [{ block: 'upcoming', hidden: true }] },
    });
    const reset = await preferences.update('user', { overviewLayout: null });
    expect(writes.at(-1)).toMatchObject({ overviewUpcoming: true });
    expect(reset.overviewUpcoming).toBe(true);
  });
});
