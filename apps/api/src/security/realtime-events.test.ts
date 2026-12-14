import { type Socket } from 'socket.io';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { type WorkspaceAccessService } from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  APPLICATION_EVENT_TYPES,
  type ApplicationEvent,
  applicationEventSchema,
  type ApplicationEventType,
  REALTIME_EVENT_NAME,
} from '@exocortex/contracts';
import { createLogger } from '@exocortex/logger';

import { type AuthService } from '../auth/auth.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';

import { SECRET_KEY } from './secret-keys';

/**
 * The realtime half of the response audit (issue #220): who receives each
 * application event, and what of it.
 *
 * The HTTP audit (`response-contracts.integration.test.ts`) asks the API
 * routes; this asks the Socket.IO gateway, through the real `RealtimeGateway`
 * with its real subscription checks, its run-event split (ADR-108), its
 * recipient-only delivery (ADR-087) and its page subscriptions (#315). Only
 * the transport and the database answers are synthetic.
 *
 * One sample of every event type is generated from its own zod contract, with
 * a distinct planted string in every text field, and broadcast once. The
 * table `AUDIENCE` says who may hear it; a type missing from the table does
 * not compile, so a new event cannot reach a socket unjudged.
 */

/**
 * Who an event type may reach.
 *
 * - `room`: every subscribed member of the workspace, guests included (they
 *   read every page of it), and nobody else.
 * - `room+page`: the room, and a reader who follows one of the pages it names
 *   through a grant that still reaches it (`pageSubscriptionSubjects`).
 * - `run`: with `recipientUserId` set, the whole event to that person and to
 *   the room a copy without what a person wrote or a model answered
 *   (`ROOM_COPY`); with it null (a run the workspace shares), the room.
 * - `recipient`: only `recipientUserId`, only where subscribed (reasoning).
 * - `never`: outbox-only, no socket at all.
 */
type Audience = 'room' | 'room+page' | 'run' | 'recipient' | 'never';

const AUDIENCE: Record<ApplicationEventType, Audience> = {
  'workspace.updated': 'room',
  'document.created': 'room',
  'document.updated': 'room',
  'document.moved': 'room',
  'document.archived': 'room',
  'document.restored': 'room',
  'document.deleted': 'room',
  'document.materialized': 'room',
  'job.progress': 'room',
  'job.completed': 'room',
  'job.failed': 'room',
  'ai.run.progress': 'run',
  'ai.run.completed': 'run',
  'ai.run.failed': 'run',
  'database.property.changed': 'room+page',
  'database.view.changed': 'room+page',
  'database.row.updated': 'room+page',
  'database.ai_fill.changed': 'room',
  'ai.conversation.compacted': 'room',
  'ai.conversation.compaction_failed': 'room',
  // A tool's name and the page it is about stay with the room, deliberately:
  // the knowledge map and the "AI works here" hint follow them (ADR-084,
  // ADR-094, ADR-108). No argument and no answer travels.
  'ai.run.tool_call': 'room',
  'ai.run.phase': 'room',
  'ai.run.reasoning': 'recipient',
  'document.content.replaced': 'room',
  'document.cover.generated': 'room',
  'document.overview.updated': 'room',
  'comment.created': 'room',
  'comment.updated': 'room',
  'comment.resolved': 'room',
  'comment.deleted': 'room',
  'render.job.updated': 'room',
  'project.files.changed': 'room',
  'project.build.updated': 'room',
  'saved-query.changed': 'room',
  'document.share.changed': 'never',
  'automation.disabled': 'never',
  'automation.run.failed': 'never',
  'work-item.changed': 'room',
  'attention.changed': 'room',
  'changeset.changed': 'room',
  'eval.changed': 'room',
  'agent.page.read': 'room',
};

/**
 * What the room may keep of a requester-only run's event. Every other
 * payload field reaches it blank (`''` or `null`).
 */
const ROOM_COPY: Partial<Record<ApplicationEventType, readonly string[]>> = {
  'ai.run.progress': ['runId', 'status', 'sequence'],
  'ai.run.completed': ['runId', 'status'],
  'ai.run.failed': ['runId', 'status', 'errorCode'],
};

// --- The workspace, its people and their sockets ------------------------------

const WORKSPACE = 'audit-workspace';
const OTHER_WORKSPACE = 'audit-elsewhere';
const DATABASE_PAGE = 'audit-database';
const ROW_PAGE = 'audit-row-page';

const MEMBERSHIPS: Record<string, Record<string, string>> = {
  'user-asker': { [WORKSPACE]: 'MEMBER', [OTHER_WORKSPACE]: 'MEMBER' },
  'user-member': { [WORKSPACE]: 'MEMBER' },
  'user-guest': { [WORKSPACE]: 'GUEST' },
  'user-stranger': { [OTHER_WORKSPACE]: 'OWNER' },
};

type Listener =
  | 'asker'
  | 'askerElsewhere'
  | 'member'
  | 'guest'
  | 'grantee'
  | 'formerGrantee'
  | 'stranger'
  | 'anonymous';

const USERS: Record<Listener, string | null> = {
  asker: 'user-asker',
  askerElsewhere: 'user-asker',
  member: 'user-member',
  guest: 'user-guest',
  grantee: 'user-grantee',
  formerGrantee: 'user-former',
  stranger: 'user-stranger',
  anonymous: null,
};

const ROOM: readonly Listener[] = ['asker', 'member', 'guest'];

/** The page grants: `user:page`. The former grantee's is withdrawn below. */
const grants = new Set([
  `user-grantee:${DATABASE_PAGE}`,
  `user-grantee:${ROW_PAGE}`,
  `user-former:${DATABASE_PAGE}`,
]);

/** Socket.IO's rooms, as far as the gateway uses them. */
class FakeServer {
  readonly rooms = new Map<string, Set<Socket>>();

  to(room: string) {
    const members = () => [...(this.rooms.get(room) ?? [])];
    return {
      emit: (name: string, event: unknown) => {
        for (const socket of members()) socket.emit(name, event);
      },
      except: (ids: string[]) => ({
        emit: (name: string, event: unknown) => {
          for (const socket of members()) if (!ids.includes(socket.id)) socket.emit(name, event);
        },
      }),
    };
  }
}

function createSocket(server: FakeServer, name: Listener): Socket {
  const socket = {
    id: name,
    data: {},
    disconnected: false,
    handshake: { headers: { 'x-audit-user': USERS[name] ?? '' } },
    join: vi.fn(async (room: string) => {
      const set = server.rooms.get(room) ?? new Set<Socket>();
      set.add(socket as unknown as Socket);
      server.rooms.set(room, set);
    }),
    leave: vi.fn(async (room: string) => {
      server.rooms.get(room)?.delete(socket as unknown as Socket);
    }),
    emit: vi.fn(),
    disconnect: vi.fn(),
  };
  return socket as unknown as Socket;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function createAudience(): Promise<{
  gateway: RealtimeGateway;
  sockets: Record<Listener, Socket>;
}> {
  grants.add(`user-former:${DATABASE_PAGE}`);
  const auth = {
    verifySession: async (headers: Record<string, string>) => {
      const userId = headers['x-audit-user'];
      return userId === undefined || userId === '' ? null : { userId };
    },
  } as unknown as AuthService;
  const access = {
    findMembershipRole: async (workspaceId: string, userId: string) =>
      MEMBERSHIPS[userId]?.[workspaceId] ?? null,
    findDocumentContext: async (documentId: string, userId: string) => {
      const member = MEMBERSHIPS[userId]?.[WORKSPACE] !== undefined;
      return member || grants.has(`${userId}:${documentId}`) ? { workspaceId: WORKSPACE } : null;
    },
    findDisabledUserIds: async () => new Set<string>(),
  } as unknown as WorkspaceAccessService;
  const gateway = new RealtimeGateway(
    auth,
    access,
    createLogger({ name: 'realtime-audit', level: 'silent' }),
    { REDIS_URL: 'redis://127.0.0.1:1' } as ApiEnv,
  );
  const server = new FakeServer();
  (gateway as unknown as { server: FakeServer }).server = server;

  const sockets = Object.fromEntries(
    (Object.keys(USERS) as Listener[]).map((name) => [name, createSocket(server, name)]),
  ) as Record<Listener, Socket>;
  for (const socket of Object.values(sockets)) await gateway.handleConnection(socket);

  for (const name of ROOM) {
    expect(await gateway.subscribeWorkspace(sockets[name], { workspaceId: WORKSPACE })).toEqual({
      ok: true,
      room: `workspace:${WORKSPACE}`,
    });
  }
  await gateway.subscribeWorkspace(sockets.askerElsewhere, { workspaceId: OTHER_WORKSPACE });
  await gateway.subscribeWorkspace(sockets.stranger, { workspaceId: OTHER_WORKSPACE });
  // Asking for a room is not the same as being in it.
  for (const name of ['stranger', 'grantee', 'formerGrantee', 'anonymous'] as const) {
    const answer = await gateway.subscribeWorkspace(sockets[name], { workspaceId: WORKSPACE });
    expect(answer.ok, `${name} joins the workspace room`).toBe(false);
  }
  for (const name of ['grantee', 'formerGrantee'] as const) {
    for (const documentId of [DATABASE_PAGE, ROW_PAGE]) {
      await gateway.subscribePage(sockets[name], { documentId });
    }
  }
  // The stranger follows the page too; the grant check answers it no.
  const refused = await gateway.subscribePage(sockets.stranger, { documentId: DATABASE_PAGE });
  expect(refused.ok).toBe(false);
  // Withdrawn after the subscription, before anything was delivered.
  grants.delete(`user-former:${DATABASE_PAGE}`);

  for (const socket of Object.values(sockets)) vi.mocked(socket.emit).mockClear();
  return { gateway, sockets };
}

function received(socket: Socket): ApplicationEvent[] {
  return vi
    .mocked(socket.emit)
    .mock.calls.filter(([name]) => name === REALTIME_EVENT_NAME)
    .map(([, event]) => event as ApplicationEvent);
}

// --- One sample of every event, from its own contract -------------------------

type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  enum?: unknown[];
  const?: unknown;
  minimum?: number;
  exclusiveMinimum?: number;
};

const EVENT_SCHEMAS = (
  z.toJSONSchema(applicationEventSchema, { io: 'input', unrepresentable: 'any' }) as {
    oneOf: JsonSchema[];
  }
).oneOf;

/** A value for `schema`; every string a planted marker naming its path. */
function sample(schema: JsonSchema, path: string): unknown {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum !== undefined) return schema.enum[0];
  const branches = schema.anyOf ?? schema.oneOf;
  if (branches !== undefined) {
    const concrete = branches.find((branch) => branch.type !== 'null' && branch.type !== undefined);
    return sample(concrete ?? branches[0] ?? {}, path);
  }
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  switch (type) {
    case 'object':
      return Object.fromEntries(
        Object.entries(schema.properties ?? {}).map(([key, child]) => [
          key,
          sample(child, `${path}.${key}`),
        ]),
      );
    case 'array':
      return [sample(schema.items ?? {}, `${path}[0]`)];
    case 'integer':
    case 'number':
      return schema.minimum ?? (schema.exclusiveMinimum ?? 0) + 1;
    case 'boolean':
      return true;
    case 'null':
      return null;
    default:
      return `planted${path}`;
  }
}

function sampleEvent(type: ApplicationEventType, recipientUserId: string | null): ApplicationEvent {
  const schema = EVENT_SCHEMAS.find((entry) => entry.properties?.type?.const === type);
  if (schema === undefined) throw new Error(`No contract for ${type}`);
  const raw = sample(schema, '') as { workspaceId: string; payload: Record<string, unknown> };
  raw.workspaceId = WORKSPACE;
  if ('recipientUserId' in raw.payload) raw.payload.recipientUserId = recipientUserId;
  if (type.startsWith('database.') && type !== 'database.ai_fill.changed') {
    raw.payload.documentId = DATABASE_PAGE;
    if ('rowId' in raw.payload) raw.payload.rowId = ROW_PAGE;
  }
  return applicationEventSchema.parse(raw);
}

function broadcast(gateway: RealtimeGateway, event: ApplicationEvent): void {
  (gateway as unknown as { broadcastLocally: (input: ApplicationEvent) => void }).broadcastLocally(
    event,
  );
}

/** Who heard what, per listener. */
async function deliver(
  gateway: RealtimeGateway,
  sockets: Record<Listener, Socket>,
  event: ApplicationEvent,
): Promise<Record<Listener, ApplicationEvent[]>> {
  for (const socket of Object.values(sockets)) vi.mocked(socket.emit).mockClear();
  broadcast(gateway, event);
  await settle();
  return Object.fromEntries(
    (Object.keys(sockets) as Listener[]).map((name) => [name, received(sockets[name])]),
  ) as Record<Listener, ApplicationEvent[]>;
}

function nobodyBut(heard: Record<Listener, ApplicationEvent[]>, allowed: readonly Listener[]) {
  return (Object.keys(heard) as Listener[]).filter(
    (name) => !allowed.includes(name) && heard[name].length > 0,
  );
}

// --- The audit -----------------------------------------------------------------

describe('realtime audit: every event type is judged', () => {
  it('has an audience for exactly the event types there are', () => {
    expect(Object.keys(AUDIENCE).sort()).toEqual([...APPLICATION_EVENT_TYPES].sort());
    expect(EVENT_SCHEMAS).toHaveLength(APPLICATION_EVENT_TYPES.length);
  });

  it('declares no field named like secret material in any event', () => {
    const offending: string[] = [];
    const walk = (schema: JsonSchema, at: string): void => {
      for (const [key, child] of Object.entries(schema.properties ?? {})) {
        if (SECRET_KEY.test(key)) offending.push(`${at}.${key}`);
        walk(child, `${at}.${key}`);
      }
      for (const branch of [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]) walk(branch, at);
      if (schema.items !== undefined) walk(schema.items, `${at}[]`);
    };
    for (const schema of EVENT_SCHEMAS) walk(schema, String(schema.properties?.type?.const));
    expect(offending).toEqual([]);
  });

  /**
   * The event bus parses every event with `applicationEventSchema` on the way
   * in and on the way out (`packages/queue/src/event-bus.ts`), and a zod
   * object strips what it does not declare. So a field a publisher adds by
   * mistake never reaches a socket; this pins the half that is the schema's.
   */
  it('drops what a publisher adds beyond the contract', () => {
    const event = {
      ...sampleEvent('workspace.updated', null),
      apiKey: 'planted-envelope',
      payload: {
        workspace: { id: 'audit-workspace', role: 'OWNER', name: 'planted-name' },
        secret: 'planted-payload',
      },
    };
    const parsed = applicationEventSchema.parse(event);
    expect(JSON.stringify(parsed)).not.toContain('planted-');
    expect(parsed.payload).toEqual({ workspace: { id: 'audit-workspace' } });
  });
});

describe('realtime audit: who hears each event', () => {
  for (const type of APPLICATION_EVENT_TYPES) {
    const audience = AUDIENCE[type];
    const variants: (string | null)[] =
      audience === 'run'
        ? ['user-asker', null]
        : audience === 'recipient'
          ? ['user-asker']
          : [null];

    for (const recipient of variants) {
      const label = recipient === null ? type : `${type} for its requester`;
      it(label, async () => {
        const { gateway, sockets } = await createAudience();
        const event = sampleEvent(type, recipient);
        const heard = await deliver(gateway, sockets, event);

        if (audience === 'never') {
          expect(nobodyBut(heard, [])).toEqual([]);
          return;
        }
        if (audience === 'recipient') {
          expect(heard.asker).toEqual([event]);
          expect(nobodyBut(heard, ['asker'])).toEqual([]);
          return;
        }
        if (audience === 'run' && recipient !== null) {
          expect(heard.asker).toEqual([event]);
          for (const name of ['member', 'guest'] as const) {
            expect(heard[name], name).toHaveLength(1);
            const copy = heard[name][0]?.payload as Record<string, unknown>;
            const kept = ROOM_COPY[type] ?? [];
            const blankOrNot = Object.entries(copy).filter(
              ([key, value]) => !kept.includes(key) && value !== '' && value !== null,
            );
            expect(blankOrNot, `${name} hears more of the run than ROOM_COPY`).toEqual([]);
          }
          expect(nobodyBut(heard, ROOM)).toEqual([]);
          return;
        }

        const allowed: readonly Listener[] = audience === 'room+page' ? [...ROOM, 'grantee'] : ROOM;
        for (const name of allowed) expect(heard[name], name).toEqual([event]);
        expect(nobodyBut(heard, allowed)).toEqual([]);
      });
    }
  }
});
