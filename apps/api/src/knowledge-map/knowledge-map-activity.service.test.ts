import { describe, expect, it, vi } from 'vitest';

import { type WorkspaceAccessService } from '@exocortex/auth';
import { KNOWLEDGE_MAP_ACTIVITY_LIMIT } from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

import { KnowledgeMapActivityService, toActivityEvent } from './knowledge-map-activity.service';

const NOW = new Date('2026-12-12T12:00:00.000Z');

function serviceWith(rows: unknown[], requireRole = vi.fn(async () => 'MEMBER')) {
  const queryRaw = vi.fn(async () => rows);
  const prisma = { $queryRaw: queryRaw } as unknown as PrismaClient;
  const access = { requireRole } as unknown as WorkspaceAccessService;
  return { service: new KnowledgeMapActivityService(prisma, access), queryRaw, requireRole };
}

function row(minutesAgo: number, kind = 'read', actor = 'assistant') {
  return {
    documentId: `page${String(minutesAgo).padStart(6, '0')}`,
    kind,
    actor,
    at: new Date(NOW.getTime() - minutesAgo * 60_000),
  };
}

describe('the knowledge map activity (issue #191)', () => {
  it('asks for the whole workspace before it reads anything', async () => {
    const refused = vi.fn(async () => {
      throw new Error('forbidden');
    });
    const { service, queryRaw } = serviceWith([], refused);
    await expect(service.list('ws1', 'user1', 24, NOW)).rejects.toThrow('forbidden');
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('answers oldest first, over the window it was asked for', async () => {
    const { service } = serviceWith([row(1, 'write', 'person'), row(30), row(90, 'created')]);
    const answer = await service.list('ws1', 'user1', 24, NOW);
    expect(answer.events.map((event) => event.kind)).toEqual(['created', 'read', 'write']);
    expect(answer.since).toBe('2026-12-11T12:00:00.000Z');
    expect(answer.until).toBe(NOW.toISOString());
    expect(answer.truncated).toBe(false);
  });

  it('says when it left the oldest out', async () => {
    const rows = Array.from({ length: KNOWLEDGE_MAP_ACTIVITY_LIMIT + 1 }, (_, index) => row(index));
    const { service } = serviceWith(rows);
    const answer = await service.list('ws1', 'user1', 24, NOW);
    expect(answer.truncated).toBe(true);
    expect(answer.events).toHaveLength(KNOWLEDGE_MAP_ACTIVITY_LIMIT);
    // The newest stay, so the last one is the one from just now.
    expect(answer.events.at(-1)?.documentId).toBe('page000000');
  });

  it('drops a row of a shape it does not know instead of guessing', () => {
    expect(toActivityEvent(row(1, 'deleted'))).toBeNull();
    expect(toActivityEvent(row(1, 'read', 'robot'))).toBeNull();
    expect(toActivityEvent(row(1))).toMatchObject({ kind: 'read', actor: 'assistant' });
  });
});
