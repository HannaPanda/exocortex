import { describe, expect, it } from 'vitest';

import {
  apiTokenHashesMatch,
  autonomousCreateParent,
  autonomousWriteTarget,
  generateApiToken,
  hashApiToken,
  isAutonomousResearchRoute,
  readBearerToken,
  requestClassFor,
  requiredScopeForRequest,
  runTokenMayRequest,
  tokenHasScope,
  tokenMayRequest,
  writeModeAllows,
} from './api-token';

describe('generateApiToken', () => {
  it('returns a secret that hashes to the stored hash', () => {
    const generated = generateApiToken();
    expect(generated.secret.startsWith('exo_')).toBe(true);
    expect(hashApiToken(generated.secret)).toBe(generated.tokenHash);
    expect(generated.prefix).toBe(generated.secret.slice(0, 12));
  });

  it('never repeats a secret', () => {
    const secrets = new Set(Array.from({ length: 50 }, () => generateApiToken().secret));
    expect(secrets.size).toBe(50);
  });
});

describe('apiTokenHashesMatch', () => {
  it('matches a hash against itself and rejects anything else', () => {
    const hash = hashApiToken('exo_whatever');
    expect(apiTokenHashesMatch(hash, hash)).toBe(true);
    expect(apiTokenHashesMatch(hash, hashApiToken('exo_something-else'))).toBe(false);
    expect(apiTokenHashesMatch(hash, hash.slice(0, 10))).toBe(false);
  });
});

describe('readBearerToken', () => {
  it('reads the token regardless of header casing and spacing', () => {
    expect(readBearerToken({ authorization: 'Bearer exo_abc' })).toBe('exo_abc');
    expect(readBearerToken({ authorization: 'bearer   exo_abc  ' })).toBe('exo_abc');
    expect(readBearerToken({ Authorization: 'Bearer exo_abc' })).toBe('exo_abc');
  });

  it('returns null when there is nothing usable', () => {
    expect(readBearerToken({})).toBeNull();
    expect(readBearerToken({ authorization: 'Basic dXNlcjpwYXNz' })).toBeNull();
    expect(readBearerToken({ authorization: 'Bearer ' })).toBeNull();
  });
});

describe('requiredScopeForRequest', () => {
  it('asks only for read on safe methods', () => {
    expect(requiredScopeForRequest('GET', '/api/workspaces')).toBe('read');
    expect(requiredScopeForRequest('HEAD', '/api/documents/abc')).toBe('read');
    expect(requiredScopeForRequest('get', '/api/search')).toBe('read');
  });

  it('asks for write on anything that changes state', () => {
    expect(requiredScopeForRequest('POST', '/api/workspaces')).toBe('write');
    expect(requiredScopeForRequest('PATCH', '/api/documents/abc')).toBe('write');
    expect(requiredScopeForRequest('DELETE', '/api/attachments/abc')).toBe('write');
  });

  it('asks for admin on the admin API, reading it included', () => {
    expect(requiredScopeForRequest('GET', '/api/admin/overview')).toBe('admin');
    expect(requiredScopeForRequest('PATCH', '/api/admin/settings')).toBe('admin');
  });

  it('asks for admin on token management, so a token cannot widen itself', () => {
    expect(requiredScopeForRequest('GET', '/api/me/api-tokens')).toBe('admin');
    expect(requiredScopeForRequest('POST', '/api/me/api-tokens')).toBe('admin');
    expect(requiredScopeForRequest('DELETE', '/api/me/api-tokens/abc')).toBe('admin');
  });

  it('asks for admin on connection management, so an agent cannot cut its watchers loose', () => {
    expect(requiredScopeForRequest('GET', '/api/me/connections')).toBe('admin');
    expect(requiredScopeForRequest('DELETE', '/api/me/connections/client123')).toBe('admin');
  });

  it('asks for admin to change an external MCP server, and only read to see one (issue #196)', () => {
    expect(requiredScopeForRequest('POST', '/api/workspaces/ws1/mcp-servers')).toBe('admin');
    expect(requiredScopeForRequest('PATCH', '/api/workspaces/ws1/mcp-servers/s1')).toBe('admin');
    expect(requiredScopeForRequest('POST', '/api/workspaces/ws1/mcp-servers/s1/check')).toBe(
      'admin',
    );
    expect(requiredScopeForRequest('PATCH', '/api/workspaces/ws1/mcp-servers/s1/tools/t1')).toBe(
      'admin',
    );
    expect(requiredScopeForRequest('GET', '/api/workspaces/ws1/mcp-servers')).toBe('read');
  });

  it('asks for admin to change an agent profile, and only read to see one (issue #143)', () => {
    expect(requiredScopeForRequest('POST', '/api/workspaces/ws1/agent-profiles')).toBe('admin');
    expect(requiredScopeForRequest('PATCH', '/api/agent-profiles/p1')).toBe('admin');
    expect(requiredScopeForRequest('POST', '/api/agent-profiles/p1/duplicate')).toBe('admin');
    expect(requiredScopeForRequest('DELETE', '/api/agent-profiles/p1')).toBe('admin');
    expect(requiredScopeForRequest('GET', '/api/workspaces/ws1/agent-profiles')).toBe('read');
    expect(requiredScopeForRequest('POST', '/api/workflows/w1/publish')).toBe('admin');
    expect(requiredScopeForRequest('POST', '/api/workflows/w1/activation')).toBe('admin');
    // Checking a graph declares itself a read on its route (issue #399).
    expect(requiredScopeForRequest('POST', '/api/workflows/w1/validate')).toBe('admin');
    expect(requiredScopeForRequest('POST', '/api/workflows/w1/validate', { readsOnly: true })).toBe(
      'read',
    );
    expect(requiredScopeForRequest('POST', '/api/workflows/w1/runs')).toBe('admin');
    expect(requiredScopeForRequest('POST', '/api/workflow-runs/r1/cancel')).toBe('admin');
    expect(requiredScopeForRequest('GET', '/api/workflow-runs/r1')).toBe('read');
    expect(requiredScopeForRequest('GET', '/api/workflows/w1')).toBe('read');
    expect(requiredScopeForRequest('DELETE', '/api/workflows/w1')).toBe('admin');
  });

  it('lets a writing token author a workflow draft, never publish it (issue #165)', () => {
    expect(requiredScopeForRequest('POST', '/api/workspaces/ws1/workflows')).toBe('write');
    expect(requiredScopeForRequest('PATCH', '/api/workflows/w1')).toBe('write');
    expect(requiredScopeForRequest('POST', '/api/workflows/w1/duplicate')).toBe('write');
    expect(requiredScopeForRequest('POST', '/api/workflows/w1/publish')).toBe('admin');
    expect(requiredScopeForRequest('POST', '/api/workflows/w1/activation')).toBe('admin');
  });

  it('lets every token report the tool calls it made, and nothing beside it (issue #402)', () => {
    expect(requiredScopeForRequest('POST', '/api/tool-usage')).toBe('read');
    expect(requiredScopeForRequest('POST', '/api/tool-usage/extra')).toBe('write');
    expect(requiredScopeForRequest('DELETE', '/api/tool-usage')).toBe('write');
    expect(requiredScopeForRequest('GET', '/api/admin/tool-usage')).toBe('admin');
  });

  it('does not confuse a lookalike path with the admin API', () => {
    expect(requiredScopeForRequest('GET', '/api/me')).toBe('read');
    expect(requiredScopeForRequest('POST', '/api/documents/admin-notes')).toBe('write');
  });
});

describe('tokenHasScope', () => {
  it('treats scopes as cumulative', () => {
    expect(tokenHasScope(['admin'], 'read')).toBe(true);
    expect(tokenHasScope(['admin'], 'write')).toBe(true);
    expect(tokenHasScope(['admin'], 'admin')).toBe(true);
    expect(tokenHasScope(['write'], 'read')).toBe(true);
    expect(tokenHasScope(['write'], 'write')).toBe(true);
  });

  it('refuses to climb upwards', () => {
    expect(tokenHasScope(['read'], 'write')).toBe(false);
    expect(tokenHasScope(['read'], 'admin')).toBe(false);
    expect(tokenHasScope(['write'], 'admin')).toBe(false);
  });

  it('grants nothing for an empty or unknown list, so it fails closed', () => {
    expect(tokenHasScope([], 'read')).toBe(false);
    expect(tokenHasScope(['nonsense'], 'read')).toBe(false);
    expect(tokenHasScope(['Admin'], 'admin')).toBe(false);
  });

  it('takes the strongest scope in the list', () => {
    expect(tokenHasScope(['read', 'write'], 'write')).toBe(true);
    expect(tokenHasScope(['read', 'nonsense'], 'write')).toBe(false);
  });
});

/** Every route a token can reach, by what it needs: a notify token reaches none of them. */
const OTHER_REQUESTS: readonly [string, string][] = [
  ['GET', '/api/workspaces'],
  ['GET', '/api/me'],
  ['GET', '/api/me/push/devices'],
  ['GET', '/api/me/notification-preferences'],
  ['GET', '/api/documents/d1/content'],
  ['POST', '/api/workspaces/w1/search'],
  ['POST', '/api/workspaces/w1/documents'],
  ['POST', '/api/documents/d1/content/patch'],
  ['PATCH', '/api/documents/d1'],
  ['DELETE', '/api/documents/d1'],
  ['POST', '/api/me/push/send'],
  ['POST', '/api/me/member-messages'],
  ['PUT', '/api/me/notification-preferences'],
  ['POST', '/api/workspaces/w1/changesets'],
  ['PATCH', '/api/work-items/w1'],
  ['POST', '/api/tool-usage'],
  ['POST', '/api/me/api-tokens'],
  ['GET', '/api/admin/overview'],
  ['POST', '/api/me/notify/extra'],
  ['GET', '/api/me/notify'],
  ['POST', '/api/me/notify2'],
];

describe('the notify scope (issue #211)', () => {
  it('gives the message to oneself a class of its own', () => {
    expect(requestClassFor('POST', '/api/me/notify')).toBe('notify');
    expect(requiredScopeForRequest('POST', '/api/me/notify')).toBe('notify');
    expect(requestClassFor('post', '/api/me/notify')).toBe('notify');
  });

  it('lets a notify-only token reach that route and nothing else', () => {
    expect(tokenHasScope(['notify'], requiredScopeForRequest('POST', '/api/me/notify'))).toBe(true);
    for (const [method, path] of OTHER_REQUESTS) {
      expect(tokenHasScope(['notify'], requiredScopeForRequest(method, path)), path).toBe(false);
    }
  });

  it('never counts notify as a read, not even a declared one', () => {
    expect(tokenHasScope(['notify'], 'read')).toBe(false);
    expect(
      tokenHasScope(
        ['notify'],
        requiredScopeForRequest('POST', '/api/documents/d1/rows/query', { readsOnly: true }),
      ),
    ).toBe(false);
  });

  it('keeps the route open to write and admin, as exo_push_send was', () => {
    expect(tokenHasScope(['write'], 'notify')).toBe(true);
    expect(tokenHasScope(['admin'], 'notify')).toBe(true);
    expect(tokenHasScope(['read'], 'notify')).toBe(false);
    expect(tokenHasScope(['propose'], 'notify')).toBe(false);
    expect(tokenHasScope([], 'notify')).toBe(false);
  });

  it('adds nothing to the scopes it is combined with', () => {
    expect(tokenHasScope(['read', 'notify'], 'read')).toBe(true);
    expect(tokenHasScope(['read', 'notify'], 'notify')).toBe(true);
    expect(tokenHasScope(['read', 'notify'], 'propose')).toBe(false);
    expect(tokenHasScope(['read', 'notify'], 'write')).toBe(false);
  });

  it('holds a run in a restricted write mode to what it was held to before', () => {
    expect(writeModeAllows('propose', requestClassFor('POST', '/api/me/notify'))).toBe(false);
    expect(writeModeAllows('read_only', requestClassFor('POST', '/api/me/notify'))).toBe(false);
  });
});

describe('asking what became of a message to oneself (issue #211)', () => {
  const STATUS = '/api/me/notify/notice-1';

  it('is an ordinary read, which every ranked scope and a read-only run reach', () => {
    expect(requestClassFor('GET', STATUS)).toBe('read');
    for (const scope of ['read', 'propose', 'write', 'admin']) {
      expect(tokenMayRequest([scope], 'GET', STATUS), scope).toBe(true);
    }
    expect(writeModeAllows('read_only', requestClassFor('GET', STATUS))).toBe(true);
  });

  it('is the one read a notify-only token may make beside sending', () => {
    expect(tokenMayRequest(['notify'], 'GET', STATUS)).toBe(true);
    expect(tokenMayRequest(['notify'], 'POST', '/api/me/notify')).toBe(true);
    for (const [method, path] of [
      ['GET', '/api/me/notify'],
      ['GET', '/api/me/notify/notice-1/targets'],
      ['GET', '/api/me/notify/..'],
      ['GET', '/api/me/notify/notice.1'],
      ['POST', STATUS],
      ['DELETE', STATUS],
      ['GET', '/api/me'],
      ['GET', '/api/me/push/devices'],
      ...OTHER_REQUESTS,
    ] as const) {
      expect(tokenMayRequest(['notify'], method, path), `${method} ${path}`).toBe(false);
    }
    expect(tokenMayRequest([], 'GET', STATUS)).toBe(false);
  });

  it('answers as tokenHasScope everywhere else', () => {
    for (const [method, path] of OTHER_REQUESTS) {
      for (const scope of ['read', 'propose', 'write', 'admin']) {
        expect(tokenMayRequest([scope], method, path), `${scope} ${method} ${path}`).toBe(
          tokenHasScope([scope], requiredScopeForRequest(method, path)),
        );
      }
    }
  });
});

describe('request classes (issue #141)', () => {
  it('counts a POST as a write unless its route says it only reads (issue #399)', () => {
    // A query in the body is still a POST; the route has to say it reads.
    expect(requestClassFor('POST', '/api/documents/d1/rows/query')).toBe('write');
    expect(requestClassFor('POST', '/api/documents/d1/rows/query', { readsOnly: true })).toBe(
      'read',
    );
    expect(requestClassFor('POST', '/api/documents/d1/rows', { readsOnly: false })).toBe('write');
    expect(
      requiredScopeForRequest('POST', '/api/workspaces/w1/saved-queries/preview', {
        readsOnly: true,
      }),
    ).toBe('read');
  });

  it('never lets the declaration lower the credentials, the admin API or a standing decision', () => {
    const readsOnly = { readsOnly: true };
    expect(requestClassFor('POST', '/api/admin/settings', readsOnly)).toBe('admin');
    expect(requestClassFor('POST', '/api/me/api-tokens', readsOnly)).toBe('admin');
    expect(requestClassFor('DELETE', '/api/me/connections/c1', readsOnly)).toBe('admin');
    expect(requestClassFor('POST', '/api/workspaces/w1/automations', readsOnly)).toBe('admin');
    expect(requestClassFor('POST', '/api/workspaces/w1/mcp-servers/s1/check', readsOnly)).toBe(
      'admin',
    );
    expect(requestClassFor('PUT', '/api/work-items/w1/autonomy', readsOnly)).toBe('admin');
  });

  it('keeps download tickets, link titles and web research where they were', () => {
    // Minting a ticket (issue #204) declares itself a read on its route; the
    // path alone no longer makes one. A link's title reaches an address
    // outside the deployment and is a write like a fetch (issue #420).
    expect(requestClassFor('POST', '/api/attachments/a1/download-tickets')).toBe('write');
    expect(
      requestClassFor('POST', '/api/attachments/a1/download-tickets', { readsOnly: true }),
    ).toBe('read');
    expect(requestClassFor('POST', '/api/attachments/a1/text/reextract')).toBe('write');
    expect(requestClassFor('POST', '/api/workspaces/w1/attachments/upload-tickets')).toBe('write');
    expect(requestClassFor('POST', '/api/workspaces/w1/research/link-title')).toBe('write');
    expect(requestClassFor('POST', '/api/workspaces/w1/research/fetch')).toBe('write');
    expect(isAutonomousResearchRoute('POST', '/api/workspaces/w1/research/link-title')).toBe(true);
  });

  it('lets a propose token report on work and propose, and nothing else', () => {
    expect(requestClassFor('PATCH', '/api/work-items/abc123')).toBe('report');
    expect(requestClassFor('POST', '/api/work-items/abc123/notes')).toBe('report');
    expect(requestClassFor('POST', '/api/work-items/abc123/delegate')).toBe('report');
    expect(requestClassFor('POST', '/api/work-items/abc123/await-children')).toBe('report');
    expect(requestClassFor('POST', '/api/workspaces/ws1/attention')).toBe('report');
    expect(requestClassFor('POST', '/api/workspaces/ws1/changesets')).toBe('propose');
    expect(requestClassFor('POST', '/api/changesets/cs1/changes')).toBe('propose');
    expect(requestClassFor('POST', '/api/changesets/cs1/submit')).toBe('propose');
    expect(requestClassFor('POST', '/api/changesets/cs1/apply')).toBe('write');
    expect(requestClassFor('POST', '/api/changesets/cs1/reject')).toBe('write');
    expect(requestClassFor('POST', '/api/workspaces/ws1/work-items')).toBe('write');
    expect(requestClassFor('POST', '/api/documents/d1/content/patch')).toBe('write');

    expect(
      tokenHasScope(['propose'], requiredScopeForRequest('POST', '/api/changesets/cs1/submit')),
    ).toBe(true);
    expect(tokenHasScope(['propose'], requiredScopeForRequest('PATCH', '/api/work-items/w1'))).toBe(
      true,
    );
    expect(
      tokenHasScope(['propose'], requiredScopeForRequest('POST', '/api/changesets/cs1/apply')),
    ).toBe(false);
    expect(
      tokenHasScope(['read'], requiredScopeForRequest('POST', '/api/changesets/cs1/submit')),
    ).toBe(false);
    expect(
      tokenHasScope(['write'], requiredScopeForRequest('POST', '/api/changesets/cs1/submit')),
    ).toBe(true);
  });

  it('holds a restricted run to its mode', () => {
    expect(writeModeAllows('read_only', 'read')).toBe(true);
    expect(writeModeAllows('read_only', 'report')).toBe(true);
    expect(writeModeAllows('read_only', 'propose')).toBe(false);
    expect(writeModeAllows('propose', 'propose')).toBe(true);
    expect(writeModeAllows('propose', 'write')).toBe(false);
    expect(writeModeAllows('propose', 'admin')).toBe(false);
  });
});

describe('runTokenMayRequest (issue #425)', () => {
  it('refuses a service token every write of the admin class', () => {
    for (const [method, path] of [
      ['PATCH', '/api/admin/users/u1/status'],
      ['PATCH', '/api/admin/storage/limit'],
      ['PATCH', '/api/admin/tool-routing'],
      ['POST', '/api/admin/invitations'],
      ['POST', '/api/admin/invitations/i1/resend'],
      ['DELETE', '/api/admin/invitations/i1'],
      ['POST', '/api/admin/account-deletions/d1/cancel'],
      ['POST', '/api/workspaces/ws1/automations'],
      ['PATCH', '/api/automations/r1'],
      ['DELETE', '/api/automations/r1'],
      ['POST', '/api/automations/r1/trigger'],
      ['PATCH', '/api/agent-profiles/p1'],
      ['POST', '/api/me/api-tokens'],
    ] as const) {
      expect(runTokenMayRequest(method, path), `${method} ${path}`).toBe(false);
    }
  });

  it('refuses the writes that change who may reach what, or decide for a person', () => {
    for (const [method, path] of [
      ['POST', '/api/documents/d1/shares'],
      ['PATCH', '/api/shares/s1'],
      ['DELETE', '/api/shares/s1'],
      ['POST', '/api/workspaces/ws1/invitations'],
      ['POST', '/api/workspaces/ws1/invitations/i1/resend'],
      ['DELETE', '/api/workspaces/ws1/invitations/i1'],
      ['POST', '/api/invitations/accept'],
      ['DELETE', '/api/work-items/w1'],
      ['POST', '/api/changesets/c1/apply'],
      ['POST', '/api/changesets/c1/reject'],
      // Promotion into a curated workspace (issue #431, ADR-021).
      ['POST', '/api/memory/facts/f1/promote'],
      // Making a page a template, changing or taking that away (issue #431).
      ['POST', '/api/workspaces/ws1/templates'],
      ['PATCH', '/api/templates/d1'],
      ['DELETE', '/api/templates/d1'],
    ] as const) {
      expect(runTokenMayRequest(method, path), `${method} ${path}`).toBe(false);
    }
  });

  it('leaves reading, the admin reports included, and every ordinary write alone', () => {
    for (const [method, path] of [
      ['GET', '/api/admin/users'],
      ['GET', '/api/admin/tool-routing'],
      ['GET', '/api/documents/d1/shares'],
      ['GET', '/api/workspaces/ws1/automations'],
      ['POST', '/api/documents/d1/content'],
      ['PATCH', '/api/work-items/w1'],
      ['POST', '/api/work-items/w1/notes'],
      ['POST', '/api/changesets/c1/submit'],
      ['DELETE', '/api/changesets/c1'],
      ['POST', '/api/workspaces/ws1/work-items'],
      ['POST', '/api/me/notify'],
      ['POST', '/api/templates/d1/pages'],
      ['POST', '/api/memory/facts'],
    ] as const) {
      expect(runTokenMayRequest(method, path), `${method} ${path}`).toBe(true);
    }
  });

  it('refuses making a page an AI rule, or changing or taking that away (issue #431)', () => {
    for (const body of [
      { aiRuleMode: 'always' },
      { aiRuleMode: 'off' },
      { aiRuleTrigger: 'Wenn es um X geht' },
      { aiRulePriority: 3 },
      { title: 'x', aiRuleMode: 'on_demand' },
    ]) {
      expect(runTokenMayRequest('PATCH', '/api/documents/d1', {}, body), JSON.stringify(body)).toBe(
        false,
      );
    }
    for (const body of [{ title: 'x' }, { layout: 'wide' }, undefined, null, 'aiRuleMode']) {
      expect(runTokenMayRequest('PATCH', '/api/documents/d1', {}, body), String(body)).toBe(true);
    }
    // Only the page itself carries the flag.
    expect(
      runTokenMayRequest('PATCH', '/api/documents/d1/values', {}, { aiRuleMode: 'always' }),
    ).toBe(true);
  });
});

describe('autonomousWriteTarget (issue #208)', () => {
  it('names the page of the four content writes', () => {
    for (const suffix of ['', '/block', '/patch', '/section']) {
      expect(autonomousWriteTarget('POST', `/api/documents/doc_00001/content${suffix}`)).toBe(
        'doc_00001',
      );
    }
  });

  it('names nothing for every other request, however close', () => {
    for (const [method, path] of [
      ['GET', '/api/documents/doc_00001/content'],
      ['PUT', '/api/documents/doc_00001/content'],
      ['POST', '/api/documents/doc_00001/content/extract-section'],
      ['POST', '/api/documents/doc_00001/move'],
      ['PATCH', '/api/documents/doc_00001'],
      ['DELETE', '/api/documents/doc_00001'],
      ['POST', '/api/documents/doc_00001/shares'],
      ['POST', '/api/documents/doc_00001/comments'],
      ['POST', '/api/documents/doc_00001/content/../../settings'],
      ['POST', '/api/documents/a/b/content'],
      ['PATCH', '/api/workspaces/ws_00001/settings'],
      ['POST', '/api/me/api-tokens'],
      ['PUT', '/api/work-items/wi_00001/autonomy'],
    ] as const) {
      expect(autonomousWriteTarget(method, path)).toBeNull();
    }
  });

  it('names the two research routes a scoped run may use, and nothing beside them', () => {
    expect(isAutonomousResearchRoute('POST', '/api/workspaces/w1/research/search')).toBe(true);
    expect(isAutonomousResearchRoute('POST', '/api/workspaces/w1/research/fetch')).toBe(true);
    expect(isAutonomousResearchRoute('GET', '/api/workspaces/w1/research/fetch')).toBe(false);
    expect(isAutonomousResearchRoute('POST', '/api/workspaces/w1/research/fetch/x')).toBe(false);
    expect(isAutonomousResearchRoute('POST', '/api/workspaces/w1/automations')).toBe(false);
  });

  it('keeps granting autonomy an admin request no token can make', () => {
    expect(requestClassFor('PUT', '/api/work-items/wi_00001/autonomy')).toBe('admin');
  });
});

describe('autonomousCreateParent (issue #397)', () => {
  it('names the parent of an ordinary page created empty or from Markdown', () => {
    for (const path of ['/api/workspaces/ws_1/documents', '/api/workspaces/ws_1/import/markdown']) {
      expect(autonomousCreateParent('POST', path, { parentId: 'doc_1', title: 'x' })).toBe('doc_1');
      expect(autonomousCreateParent('post', path, { parentId: 'doc_1', type: 'PAGE' })).toBe(
        'doc_1',
      );
    }
    expect(requestClassFor('POST', '/api/workspaces/ws_1/documents')).toBe('write');
    expect(requestClassFor('POST', '/api/workspaces/ws_1/import/markdown')).toBe('write');
  });

  it('names nothing for the top of a workspace, another type or another route', () => {
    const create = '/api/workspaces/ws_1/documents';
    expect(autonomousCreateParent('POST', create, { title: 'x' })).toBeNull();
    expect(autonomousCreateParent('POST', create, { parentId: null })).toBeNull();
    expect(autonomousCreateParent('POST', create, { parentId: '' })).toBeNull();
    expect(autonomousCreateParent('POST', create, { parentId: 7 })).toBeNull();
    expect(
      autonomousCreateParent('POST', create, { parentId: 'doc_1', type: 'COLLECTION' }),
    ).toBeNull();
    expect(
      autonomousCreateParent('POST', create, { parentId: 'doc_1', type: 'PROJECT' }),
    ).toBeNull();
    expect(autonomousCreateParent('POST', create, null)).toBeNull();
    expect(autonomousCreateParent('PUT', create, { parentId: 'doc_1' })).toBeNull();
    for (const path of [
      '/api/workspaces/ws_1/documents/doc_1',
      '/api/workspaces/ws_1/import/notion',
      '/api/workspaces/ws_1/templates/t1/use',
      '/api/workspaces/ws_1/databases',
      '/api/documents/doc_1/content/extract-section',
    ]) {
      expect(autonomousCreateParent('POST', path, { parentId: 'doc_1' })).toBeNull();
    }
  });
});
