import { describe, expect, it } from 'vitest';

import { domainsFromToolCalls, externalToolsFromToolCalls } from './carried-domains';

function call(toolName: string, status = 'succeeded', openedDomain?: string): unknown {
  return {
    iteration: 1,
    toolName,
    status,
    target: null,
    resultChars: 10,
    resultTruncated: false,
    untrustedOrigin: null,
    repeated: false,
    pausedRun: false,
    failureCode: null,
    ...(openedDomain === undefined ? {} : { openedDomain }),
  };
}

/**
 * What a conversation's earlier runs hand on to the next one (issue #206).
 * The case that named it: a run opened `lifecycle` and archived a page, and
 * the next message of the same conversation was not offered archiving again.
 */
describe('domainsFromToolCalls', () => {
  it('carries the domain of a tool that was used and the one the toolbox opened', () => {
    expect(
      domainsFromToolCalls([
        call('exo_toolbox', 'succeeded', 'attachments'),
        call('exo_page_archive'),
        call('exo_page_read'),
      ]),
    ).toEqual(['lifecycle', 'attachments']);
  });

  it('leaves out what every run has, and calls that never reached their tool', () => {
    expect(
      domainsFromToolCalls([
        call('exo_page_read'),
        call('exo_search'),
        call('exo_database_query', 'refused'),
        call('exo_render_start', 'undelivered'),
      ]),
    ).toEqual([]);
  });

  it('carries a failed call, which still says what the task reached for', () => {
    expect(domainsFromToolCalls([call('exo_page_trash', 'failed')])).toEqual(['lifecycle']);
  });

  it('ignores rows it cannot read and tools that no longer exist', () => {
    expect(domainsFromToolCalls([{ toolName: 3 }, call('exo_gone_since_last_week')])).toEqual([]);
  });
});

describe('domainsFromToolCalls and external tools (issue #393, ADR-124)', () => {
  it('carries external when a run used an external tool or opened them', () => {
    expect(domainsFromToolCalls([call('mcp_health__get_weight')])).toEqual(['external']);
    expect(domainsFromToolCalls([call('exo_toolbox', 'succeeded', 'external')])).toEqual([
      'external',
    ]);
  });
});

describe('externalToolsFromToolCalls (issue #429)', () => {
  it('carries the external tools that were called, once each, not the opening', () => {
    expect(
      externalToolsFromToolCalls([
        call('mcp_health__log_meal'),
        call('mcp_health__search_foods'),
        call('mcp_health__search_foods', 'failed'),
        call('exo_toolbox', 'succeeded', 'external'),
        call('exo_page_read'),
      ]),
    ).toEqual(['mcp_health__log_meal', 'mcp_health__search_foods']);
  });

  it('leaves out a call that never reached its tool', () => {
    expect(externalToolsFromToolCalls([call('mcp_health__log_meal', 'refused')])).toEqual([]);
    expect(externalToolsFromToolCalls([{ toolName: 3 }])).toEqual([]);
  });
});
