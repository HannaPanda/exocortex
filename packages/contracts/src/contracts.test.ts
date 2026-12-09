import { describe, expect, it } from 'vitest';

import {
  databaseFilterGroupSchema,
  databaseFilterOperatorSchema,
  databasePropertyTypeSchema,
  databaseViewSchema,
  updateDatabaseViewRequestSchema,
} from './database-views';
import {
  createDocumentRequestSchema,
  moveDocumentRequestSchema,
  updateDocumentRequestSchema,
} from './documents';
import { API_ERROR_CODES, API_ERROR_STATUS } from './errors';
import { applicationEventSchema, workspaceRoom } from './events';
import { JOB_SCHEMAS, QUEUE_NAMES } from './jobs';
import {
  MAX_CHAT_MODELS,
  SYMBOL_SHORTCUTS,
  updateUserPreferencesRequestSchema,
  userPreferencesSchema,
} from './locale';
import { DEFAULT_OVERVIEW_LAYOUT } from './overview-layout';
import { WORKSPACE_ROLE_RANK } from './primitives';
import { updateWorkspaceRequestSchema } from './workspaces';

describe('document contracts', () => {
  it('applies German defaults for new pages', () => {
    const parsed = createDocumentRequestSchema.parse({});
    expect(parsed.title).toBe('Unbenannte Seite');
    expect(parsed.type).toBe('PAGE');
  });

  it('rejects an unknown document type', () => {
    expect(() => createDocumentRequestSchema.parse({ type: 'DATABASE' })).toThrow();
  });

  it('requires an explicit parentId on move (null means root)', () => {
    expect(() => moveDocumentRequestSchema.parse({})).toThrow();
    expect(moveDocumentRequestSchema.parse({ parentId: null }).parentId).toBeNull();
  });

  it('leaves the target workspace optional on move, for backward compatibility', () => {
    const parsed = moveDocumentRequestSchema.parse({ parentId: null });
    expect(parsed.workspaceId).toBeUndefined();
    expect(
      moveDocumentRequestSchema.parse({ parentId: null, workspaceId: 'workspace_abcdefgh' })
        .workspaceId,
    ).toBe('workspace_abcdefgh');
  });
});

describe('page icons', () => {
  it('takes an emoji as the character it is', () => {
    expect(updateDocumentRequestSchema.parse({ icon: '🧠' }).icon).toBe('🧠');
  });

  it('takes a drawn icon from the curated set', () => {
    expect(updateDocumentRequestSchema.parse({ icon: 'lucide:folder' }).icon).toBe('lucide:folder');
  });

  // The curated set is what the picker *offers* first, not what it allows: the
  // search reaches every icon Lucide draws, so the contract has to as well.
  it('takes a drawn icon from outside the curated set', () => {
    expect(updateDocumentRequestSchema.parse({ icon: 'lucide:banana' }).icon).toBe('lucide:banana');
  });

  // Without this, an unknown name would leave the page with an icon that renders
  // as nothing — and the MCP tools write this field too.
  it('rejects a drawn icon Lucide does not have', () => {
    expect(() =>
      updateDocumentRequestSchema.parse({ icon: 'lucide:definitely-not-an-icon' }),
    ).toThrow();
  });

  // The longest name Lucide has is 35 characters, which the old 32-character
  // limit would have refused before the name was ever looked up.
  it('takes the longest icon name Lucide has', () => {
    expect(
      updateDocumentRequestSchema.parse({ icon: 'lucide:square-centerline-dashed-horizontal' })
        .icon,
    ).toBe('lucide:square-centerline-dashed-horizontal');
  });

  it('rejects an icon that is empty after trimming', () => {
    expect(() => updateDocumentRequestSchema.parse({ icon: '  ' })).toThrow();
  });

  it('takes null to clear the icon', () => {
    expect(updateDocumentRequestSchema.parse({ icon: null }).icon).toBeNull();
  });

  it('accepts a colour from the palette and rejects anything else', () => {
    expect(updateDocumentRequestSchema.parse({ iconColor: 'blue' }).iconColor).toBe('blue');
    expect(() => updateDocumentRequestSchema.parse({ iconColor: 'chartreuse' })).toThrow();
  });

  it('counts a colour on its own as a change worth sending', () => {
    expect(() => updateDocumentRequestSchema.parse({})).toThrow();
    expect(updateDocumentRequestSchema.parse({ iconColor: null }).iconColor).toBeNull();
  });
});

describe('application events', () => {
  it('validates a job progress event', () => {
    const event = applicationEventSchema.parse({
      type: 'job.progress',
      workspaceId: 'workspace_abcdefgh',
      emittedAt: '2026-08-04T10:00:00.000Z',
      correlationId: 'corr-1',
      payload: {
        jobId: '42',
        queue: 'document-materialization',
        progress: 50,
        step: 'readingContent',
      },
    });
    expect(event.type).toBe('job.progress');
  });

  it('refuses a progress event that carries a sentence instead of a step (issue #98)', () => {
    const result = applicationEventSchema.safeParse({
      type: 'job.progress',
      workspaceId: 'workspace_abcdefgh',
      emittedAt: '2026-08-04T10:00:00.000Z',
      correlationId: 'corr-1',
      payload: {
        jobId: '42',
        queue: 'document-materialization',
        progress: 50,
        step: 'Seite wird verarbeitet',
      },
    });
    expect(result.success).toBe(false);
  });

  it('validates a run phase event and carries nothing but the phase (issue #6)', () => {
    const event = applicationEventSchema.parse({
      type: 'ai.run.phase',
      workspaceId: 'workspace_abcdefgh',
      emittedAt: '2026-08-09T10:00:00.000Z',
      correlationId: 'corr-2',
      payload: { runId: 'run_abcdefgh', phase: 'reasoning' },
    });
    // Reasoning text and compaction summaries must never ride along on the
    // event bus; the payload has no field that could carry them.
    expect(event.payload).toEqual({ runId: 'run_abcdefgh', phase: 'reasoning' });
  });

  it('rejects a phase the worker does not publish', () => {
    expect(() =>
      applicationEventSchema.parse({
        type: 'ai.run.phase',
        workspaceId: 'workspace_abcdefgh',
        emittedAt: '2026-08-09T10:00:00.000Z',
        correlationId: 'corr-2',
        payload: { runId: 'run_abcdefgh', phase: 'daydreaming' },
      }),
    ).toThrow();
  });

  it('rejects an unknown event type', () => {
    expect(() =>
      applicationEventSchema.parse({
        type: 'document.exploded',
        workspaceId: 'workspace_abcdefgh',
        emittedAt: '2026-08-04T10:00:00.000Z',
        correlationId: 'c',
        payload: {},
      }),
    ).toThrow();
  });

  it('derives room names server-side', () => {
    expect(workspaceRoom('workspace_1')).toBe('workspace:workspace_1');
  });
});

describe('job payloads', () => {
  it('has a schema for every queue', () => {
    for (const queue of Object.values(QUEUE_NAMES)) {
      expect(JOB_SCHEMAS[queue]).toBeDefined();
    }
  });

  it('rejects a materialization job without a correlation id', () => {
    expect(() =>
      JOB_SCHEMAS[QUEUE_NAMES.documentMaterialization].parse({
        documentId: 'document_abcdefgh',
        workspaceId: 'workspace_abcdefgh',
        yjsUpdatedAt: 1,
        reason: 'import',
      }),
    ).toThrow();
  });
});

describe('error contract', () => {
  it('maps every error code to an HTTP status', () => {
    for (const code of API_ERROR_CODES) {
      expect(API_ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
    }
  });
});

describe('workspace roles', () => {
  it('ranks roles from guest to owner', () => {
    expect(WORKSPACE_ROLE_RANK.GUEST).toBeLessThan(WORKSPACE_ROLE_RANK.MEMBER);
    expect(WORKSPACE_ROLE_RANK.MEMBER).toBeLessThan(WORKSPACE_ROLE_RANK.ADMIN);
    expect(WORKSPACE_ROLE_RANK.ADMIN).toBeLessThan(WORKSPACE_ROLE_RANK.OWNER);
  });
});

describe('user preferences contract (issue #282)', () => {
  it('changes only what a request names, and refuses one that names nothing', () => {
    expect(() => updateUserPreferencesRequestSchema.parse({})).toThrow();
    expect(updateUserPreferencesRequestSchema.parse({ chatScroll: 'answerStart' })).toEqual({
      chatScroll: 'answerStart',
    });
    expect(updateUserPreferencesRequestSchema.parse({ locale: null })).toEqual({ locale: null });
  });

  it('knows exactly the two ways the chat scrolls', () => {
    expect(() => updateUserPreferencesRequestSchema.parse({ chatScroll: 'bottom' })).toThrow();
    expect(
      userPreferencesSchema.parse({
        locale: 'de',
        chatScroll: 'follow',
        outlinePinned: 'column',
        outlineTransparency: 'none',
        outlineDodge: true,
        outlineHoverExpand: false,
        activeBlockMarker: true,
        activeBlockMarkerSpan: 'block',
        presenceDeviceType: true,
        chatDoneNotification: true,
        codeLineNumbers: 'hover',
        motion: 'subtle',
        accent: 'amber',
        typingFocus: false,
        overviewUpcoming: true,
        overviewLayout: DEFAULT_OVERVIEW_LAYOUT,
        homeWorkspaceId: null,
        timeFormat: 'auto',
        timeZone: null,
        spellcheck: true,
        spellcheckLanguage: null,
        symbolShortcuts: true,
        chatModels: [],
      }).chatScroll,
    ).toBe('follow');
  });
});

describe('outline preferences contract (issue #283)', () => {
  it('knows where a pinned outline sits and how much it lets through', () => {
    expect(updateUserPreferencesRequestSchema.parse({ outlinePinned: 'overlay' })).toEqual({
      outlinePinned: 'overlay',
    });
    expect(updateUserPreferencesRequestSchema.parse({ outlineTransparency: 'strong' })).toEqual({
      outlineTransparency: 'strong',
    });
    expect(() => updateUserPreferencesRequestSchema.parse({ outlinePinned: 'beside' })).toThrow();
    expect(() => updateUserPreferencesRequestSchema.parse({ outlineTransparency: 0.5 })).toThrow();
  });

  it('switches stepping aside for the caret on and off, and nothing else', () => {
    expect(updateUserPreferencesRequestSchema.parse({ outlineDodge: false })).toEqual({
      outlineDodge: false,
    });
    expect(() => updateUserPreferencesRequestSchema.parse({ outlineDodge: 'yes' })).toThrow();
  });

  it('switches opening the scale on hover on and off', () => {
    expect(updateUserPreferencesRequestSchema.parse({ outlineHoverExpand: true })).toEqual({
      outlineHoverExpand: true,
    });
    expect(() => updateUserPreferencesRequestSchema.parse({ outlineHoverExpand: 1 })).toThrow();
  });
});

describe('active block marker contract (issue #238)', () => {
  it('switches the mark beside the block of the caret on and off', () => {
    expect(updateUserPreferencesRequestSchema.parse({ activeBlockMarker: false })).toEqual({
      activeBlockMarker: false,
    });
    expect(() => updateUserPreferencesRequestSchema.parse({ activeBlockMarker: 'on' })).toThrow();
  });

  it('marks the whole block or only the caret line, and nothing else (issue #370)', () => {
    expect(updateUserPreferencesRequestSchema.parse({ activeBlockMarkerSpan: 'line' })).toEqual({
      activeBlockMarkerSpan: 'line',
    });
    expect(() =>
      updateUserPreferencesRequestSchema.parse({ activeBlockMarkerSpan: 'paragraph' }),
    ).toThrow();
  });
});

describe('presence device type contract (issue #297)', () => {
  it('switches showing the device type to the others on and off, and nothing else', () => {
    expect(updateUserPreferencesRequestSchema.parse({ presenceDeviceType: false })).toEqual({
      presenceDeviceType: false,
    });
    expect(() =>
      updateUserPreferencesRequestSchema.parse({ presenceDeviceType: 'mobile' }),
    ).toThrow();
  });
});

describe('code line numbers contract (issue #321)', () => {
  it('takes off, hover or always and nothing else', () => {
    for (const codeLineNumbers of ['off', 'hover', 'always'] as const) {
      expect(updateUserPreferencesRequestSchema.parse({ codeLineNumbers })).toEqual({
        codeLineNumbers,
      });
    }
    expect(() => updateUserPreferencesRequestSchema.parse({ codeLineNumbers: true })).toThrow();
    expect(() => updateUserPreferencesRequestSchema.parse({ codeLineNumbers: 'focus' })).toThrow();
  });
});

describe('accent contract (issue #371)', () => {
  it('takes one of the offered accent colours and nothing else', () => {
    for (const accent of ['amber', 'red', 'violet', 'blue'] as const) {
      expect(updateUserPreferencesRequestSchema.parse({ accent })).toEqual({ accent });
    }
    expect(() => updateUserPreferencesRequestSchema.parse({ accent: '#ff0000' })).toThrow();
    expect(() => updateUserPreferencesRequestSchema.parse({ accent: 'green' })).toThrow();
  });
});

describe('motion contract (issue #299)', () => {
  it('takes off, subtle or more and nothing else', () => {
    for (const motion of ['off', 'subtle', 'more'] as const) {
      expect(updateUserPreferencesRequestSchema.parse({ motion })).toEqual({ motion });
    }
    expect(() => updateUserPreferencesRequestSchema.parse({ motion: false })).toThrow();
    expect(() => updateUserPreferencesRequestSchema.parse({ motion: 'reduce' })).toThrow();
  });
});

describe('chat done notification contract (issue #320)', () => {
  it('switches the open tab announcing a finished answer on and off, and nothing else', () => {
    expect(updateUserPreferencesRequestSchema.parse({ chatDoneNotification: false })).toEqual({
      chatDoneNotification: false,
    });
    expect(() =>
      updateUserPreferencesRequestSchema.parse({ chatDoneNotification: 'always' }),
    ).toThrow();
  });
});

describe('chat models preference contract (issue #271)', () => {
  it('replaces the list, trimmed and without repeats, and clears it with an empty one', () => {
    expect(
      updateUserPreferencesRequestSchema.parse({
        chatModels: [' openai/gpt-5 ', 'openai/gpt-5', 'anthropic/claude'],
      }),
    ).toEqual({ chatModels: ['openai/gpt-5', 'anthropic/claude'] });
    expect(updateUserPreferencesRequestSchema.parse({ chatModels: [] })).toEqual({
      chatModels: [],
    });
  });

  it('refuses an empty slug and a list that is not one', () => {
    expect(() => updateUserPreferencesRequestSchema.parse({ chatModels: [''] })).toThrow();
    expect(() =>
      updateUserPreferencesRequestSchema.parse({ chatModels: 'openai/gpt-5' }),
    ).toThrow();
    expect(() =>
      updateUserPreferencesRequestSchema.parse({
        chatModels: Array.from({ length: MAX_CHAT_MODELS + 1 }, (_, i) => `m/${i}`),
      }),
    ).toThrow();
  });
});

describe('time format preference contract (issue #255)', () => {
  it('knows the clock of the language and the two fixed ones, and nothing else', () => {
    for (const timeFormat of ['auto', '24h', '12h'] as const) {
      expect(updateUserPreferencesRequestSchema.parse({ timeFormat })).toEqual({ timeFormat });
    }
    expect(() => updateUserPreferencesRequestSchema.parse({ timeFormat: 'h23' })).toThrow();
    expect(() => updateUserPreferencesRequestSchema.parse({ timeFormat: 24 })).toThrow();
  });
});

describe('symbol shortcuts contract (issue #380)', () => {
  it('lists every code once, in brackets, and takes a boolean switch', () => {
    const codes = SYMBOL_SHORTCUTS.map((entry) => entry.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(code).toMatch(/^\([a-z/?+\-!*]+\)$/);
    expect(updateUserPreferencesRequestSchema.parse({ symbolShortcuts: false })).toEqual({
      symbolShortcuts: false,
    });
    expect(() => updateUserPreferencesRequestSchema.parse({ symbolShortcuts: 'off' })).toThrow();
  });
});

describe('spell check preference contract (issue #294)', () => {
  it('takes a listed language, null for the interface language, and nothing else', () => {
    expect(updateUserPreferencesRequestSchema.parse({ spellcheckLanguage: 'de-CH' })).toEqual({
      spellcheckLanguage: 'de-CH',
    });
    expect(updateUserPreferencesRequestSchema.parse({ spellcheckLanguage: null })).toEqual({
      spellcheckLanguage: null,
    });
    expect(updateUserPreferencesRequestSchema.parse({ spellcheck: false })).toEqual({
      spellcheck: false,
    });
    expect(() =>
      updateUserPreferencesRequestSchema.parse({ spellcheckLanguage: 'de_CH' }),
    ).toThrow();
    expect(() => updateUserPreferencesRequestSchema.parse({ spellcheck: 'off' })).toThrow();
  });
});

describe('time zone preference contract (issue #328)', () => {
  it('takes an IANA zone the runtime knows, or null for the device, and nothing else', () => {
    expect(updateUserPreferencesRequestSchema.parse({ timeZone: 'Europe/Berlin' })).toEqual({
      timeZone: 'Europe/Berlin',
    });
    expect(updateUserPreferencesRequestSchema.parse({ timeZone: null })).toEqual({
      timeZone: null,
    });
    expect(() =>
      updateUserPreferencesRequestSchema.parse({ timeZone: 'Europe/Atlantis' }),
    ).toThrow();
    expect(() => updateUserPreferencesRequestSchema.parse({ timeZone: '' })).toThrow();
    expect(() => updateUserPreferencesRequestSchema.parse({ timeZone: 2 })).toThrow();
  });
});

describe('workspace update contract', () => {
  it('requires at least one of name or slug', () => {
    expect(() => updateWorkspaceRequestSchema.parse({})).toThrow();
    expect(updateWorkspaceRequestSchema.parse({ name: 'Neuer Name' }).name).toBe('Neuer Name');
    expect(updateWorkspaceRequestSchema.parse({ slug: 'neuer-slug' }).slug).toBe('neuer-slug');
    expect(updateWorkspaceRequestSchema.parse({ isMemory: true }).isMemory).toBe(true);
    expect(updateWorkspaceRequestSchema.parse({ isMemory: false }).isMemory).toBe(false);
  });

  it('rejects a slug that is not lowercase kebab-case', () => {
    expect(() => updateWorkspaceRequestSchema.parse({ slug: 'Not Valid!' })).toThrow();
  });
});

describe('database contracts', () => {
  it('accepts every declared property type, including the reserved ones', () => {
    for (const type of ['TEXT', 'RELATION', 'ROLLUP', 'FORMULA']) {
      expect(databasePropertyTypeSchema.parse(type)).toBe(type);
    }
  });

  it('rejects an unknown property type', () => {
    expect(() => databasePropertyTypeSchema.parse('DATABASE')).toThrow();
  });

  it('rejects an unknown filter operator', () => {
    expect(() => databaseFilterOperatorSchema.parse('starts_with')).toThrow();
  });

  it('round-trips a nested AND/OR filter group', () => {
    const group = {
      combinator: 'or',
      conditions: [
        { propertyId: 'property_abcdefgh', operator: 'equals', value: 'Erledigt' },
        {
          combinator: 'and',
          conditions: [
            { propertyId: 'property_ijklmnop', operator: 'is_not_empty' },
            { propertyId: 'property_qrstuvwx', operator: 'on_or_before', value: '2026-12-31' },
          ],
        },
      ],
    };
    const parsed = databaseFilterGroupSchema.parse(group);
    expect(parsed).toEqual(group);
  });

  it('rejects a filter group deeper than the combinator/condition shape allows', () => {
    expect(() => databaseFilterGroupSchema.parse({ combinator: 'xor', conditions: [] })).toThrow();
  });

  it('parses a full TABLE view with defaults applied to config', () => {
    const view = databaseViewSchema.parse({
      id: 'view_abcdefgh',
      documentId: 'document_abcdefgh',
      type: 'TABLE',
      name: 'Alle Einträge',
      orderKey: 'V',
      filters: { combinator: 'and', conditions: [] },
      sorts: [],
      groupByPropertyId: null,
      config: {},
      createdAt: '2026-08-05T00:00:00.000Z',
      updatedAt: '2026-08-05T00:00:00.000Z',
    });
    expect(view.config.visibleProperties).toEqual([]);
  });

  it('leaves a config field the caller did not mention absent', () => {
    // The update endpoint merges `config` shallowly onto the stored one, so a
    // default filled in here would reset `rowHeight` instead of keeping it.
    const parsed = updateDatabaseViewRequestSchema.parse({
      config: { columnWidths: { title: 320 } },
    });
    expect(parsed.config).toEqual({ columnWidths: { title: 320 } });
    expect(parsed.config).not.toHaveProperty('rowHeight');
    expect(parsed.config).not.toHaveProperty('visibleProperties');
  });

  it('rejects a column width outside the allowed bounds', () => {
    expect(() =>
      updateDatabaseViewRequestSchema.parse({ config: { columnWidths: { title: 4000 } } }),
    ).toThrow();
  });
});
