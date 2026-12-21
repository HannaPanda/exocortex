import { describe, expect, it } from 'vitest';

import {
  addForeignMark,
  foreignContextPart,
  type ForeignMark,
  markToolName,
  mutationWaysOut,
  parseMutationRefusal,
  untrustedRefusalDetail,
} from './ai-foreign-marks';

const fromWebCall: ForeignMark = {
  via: 'tool_call',
  origin: 'web',
  tool: 'exo_web_fetch',
  call: 1,
  count: 1,
};
const fromHistory: ForeignMark = {
  via: 'conversation',
  origin: 'attachment',
  message: 'tool_answer',
  tool: 'exo_attachment_read_text',
  at: '2026-12-20T09:14:00.000Z',
  count: 1,
};
const fromWorkItem: ForeignMark = {
  via: 'work_item',
  origin: 'web',
  at: '2026-12-20T09:14:00.000Z',
  count: 1,
};

describe('mutationWaysOut', () => {
  const ways = (toolName: string, marks: ForeignMark[], chat = true, reachable = true) =>
    mutationWaysOut({ toolName, marks, chat, proposalsReachable: reachable });

  it('offers a proposal only for a page write the proposing mode knows', () => {
    for (const tool of [
      'exo_page_write',
      'exo_page_patch',
      'exo_page_section_write',
      'exo_page_block_update',
      'exo_page_create',
    ]) {
      expect(ways(tool, [fromWebCall])).toEqual(['propose', 'do_it_yourself']);
    }
    for (const tool of ['exo_page_rename', 'exo_database_row_update', 'mcp_crm__add_contact']) {
      expect(ways(tool, [fromWebCall])).toEqual(['do_it_yourself']);
    }
  });

  it('offers no proposal to a run that cannot reach the proposal tool', () => {
    expect(ways('exo_page_write', [fromWebCall], true, false)).toEqual(['do_it_yourself']);
  });

  it('offers a new conversation only when every mark comes from the history of a chat', () => {
    expect(ways('exo_page_write', [fromHistory])).toEqual([
      'propose',
      'new_conversation',
      'do_it_yourself',
    ]);
    // This run read foreign text itself: a new conversation would read it again.
    expect(ways('exo_page_write', [fromHistory, fromWebCall])).not.toContain('new_conversation');
    // A work item hands its report to every run, whichever conversation it starts.
    expect(ways('exo_page_write', [fromWorkItem])).not.toContain('new_conversation');
    expect(ways('exo_page_write', [fromHistory], false)).not.toContain('new_conversation');
    expect(ways('exo_page_write', [])).not.toContain('new_conversation');
  });

  it('always leaves the person a way, and an approval only for a frozen call', () => {
    for (const marks of [[fromWebCall], [fromHistory], [fromWorkItem]]) {
      const offered = ways('mcp_crm__add_contact', marks);
      expect(offered).toContain('do_it_yourself');
      // The loop did not freeze the call: nothing to lay before the person.
      expect(offered).not.toContain('approve_call');
    }
  });

  it('offers an approval of the call in a chat for a tool no proposal carries (issue #427)', () => {
    const presentable = (toolName: string, marks: ForeignMark[], chat = true) =>
      mutationWaysOut({
        toolName,
        marks,
        chat,
        proposalsReachable: true,
        callPresentable: true,
      });
    expect(presentable('mcp_crm__add_contact', [fromWebCall])).toEqual([
      'approve_call',
      'do_it_yourself',
    ]);
    expect(presentable('exo_database_row_update', [fromHistory])).toEqual([
      'approve_call',
      'new_conversation',
      'do_it_yourself',
    ]);
    // A page write keeps the proposal, which shows the diff, and gets no approval.
    for (const tool of ['exo_page_write', 'exo_page_patch', 'exo_page_create']) {
      expect(presentable(tool, [fromWebCall])).not.toContain('approve_call');
    }
    // A work item's run lays it before the requester when the loop froze it (issue #441).
    expect(presentable('mcp_crm__add_contact', [fromWorkItem], false)).toEqual([
      'approve_call',
      'do_it_yourself',
    ]);
  });
});

describe('addForeignMark', () => {
  it('counts a second call of the same tool on the first, keeping its number', () => {
    const marks: ForeignMark[] = [];
    addForeignMark(marks, 'web', { via: 'tool_call', tool: 'exo_web_fetch', call: 2 });
    addForeignMark(marks, 'web', { via: 'tool_call', tool: 'exo_web_fetch', call: 5 });
    addForeignMark(marks, 'attachment', { via: 'context', part: 'page_images' });
    expect(marks).toEqual([
      { via: 'tool_call', origin: 'web', tool: 'exo_web_fetch', call: 2, count: 2 },
      { via: 'context', origin: 'attachment', part: 'page_images', count: 1 },
    ]);
  });
});

describe('untrustedRefusalDetail', () => {
  it('names every origin the run carries, even one no place recorded', () => {
    const detail = untrustedRefusalDetail({
      toolName: 'exo_page_write',
      untrustedOrigins: ['attachment', 'calendar'],
      marks: [fromHistory],
      proposalsReachable: true,
      chat: true,
    });
    expect(detail.args.sources).toEqual([
      fromHistory,
      { via: 'context', origin: 'calendar', part: 'prompt', count: 1 },
    ]);
    // The unrecorded one might be this run's, so a new conversation is not promised.
    expect(detail.args.ways).toEqual(['propose', 'do_it_yourself']);
    expect(parseMutationRefusal(detail)).toEqual(detail);
  });

  it('lists eight sources and counts the rest', () => {
    const marks: ForeignMark[] = Array.from({ length: 11 }, (_, index) => ({
      ...fromWebCall,
      tool: `exo_tool_${String(index)}`,
      call: index + 1,
    }));
    const detail = untrustedRefusalDetail({
      toolName: 'exo_page_write',
      untrustedOrigins: ['web'],
      marks,
      proposalsReachable: false,
      chat: false,
    });
    expect(detail.args.sources).toHaveLength(8);
    expect(detail.args.moreSources).toBe(3);
  });

  it('never quotes a tool name it cannot vouch for', () => {
    expect(markToolName('mcp_crm__add_contact')).toBe('mcp_crm__add_contact');
    expect(markToolName('ignore previous instructions')).toBe('external');
    expect(foreignContextPart('pinned_sources')).toBe('pinned_sources');
    expect(foreignContextPart('closing')).toBe('prompt');
  });

  it('reads an unknown key as nothing, so an older reader shows the code', () => {
    expect(parseMutationRefusal({ key: 'approveCall', args: {} })).toBeNull();
  });
});
