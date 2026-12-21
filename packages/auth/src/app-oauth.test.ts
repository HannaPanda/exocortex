import { describe, expect, it } from 'vitest';

import { appTokenMayRequest, requestClassFor } from './api-token';
import {
  APP_ACCESS_TOKEN_PREFIX,
  APP_OAUTH_CLIENTS,
  APP_REFRESH_TOKEN_PREFIX,
  appRedirectWith,
  checkAppAuthorization,
  findAppClient,
  generateAppSecret,
  hashAppSecret,
  looksLikeAppSecret,
  normalizeAppDeviceName,
  pkceChallengeOf,
  pkceVerifierMatches,
} from './app-oauth';

const RELEASE_REDIRECT = 'io.github.hannapanda.exocortex:/oauth2redirect';
const DEBUG_REDIRECT = 'io.github.hannapanda.exocortex.debug:/oauth2redirect';
const VERIFIER = 'a'.repeat(20) + '-._~' + 'B'.repeat(30);
const CHALLENGE = pkceChallengeOf(VERIFIER);

function request(overrides: Record<string, string | null> = {}) {
  return {
    client_id: 'exocortex-android',
    redirect_uri: RELEASE_REDIRECT,
    response_type: 'code',
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
    state: 'xyz',
    scope: 'app',
    device_name: 'Pixel 8',
    ...overrides,
  };
}

describe('the registered app client', () => {
  it('is public, with the release and the debug redirect and nothing else', () => {
    const client = findAppClient('exocortex-android');
    expect(client?.redirectUris).toEqual([RELEASE_REDIRECT, DEBUG_REDIRECT]);
    expect(APP_OAUTH_CLIENTS).toHaveLength(1);
    expect(findAppClient('chatgpt')).toBeNull();
    expect(findAppClient(undefined)).toBeNull();
  });
});

describe('generateAppSecret', () => {
  it('stores only a hash that depends on the whole secret, prefix included', () => {
    const access = generateAppSecret(APP_ACCESS_TOKEN_PREFIX);
    expect(access.secret.startsWith('exoa_')).toBe(true);
    expect(access.hash).toBe(hashAppSecret(access.secret));
    expect(access.hash).not.toContain(access.secret);
    const swapped = `${APP_REFRESH_TOKEN_PREFIX}${access.secret.slice(APP_ACCESS_TOKEN_PREFIX.length)}`;
    expect(hashAppSecret(swapped)).not.toBe(access.hash);
    expect(looksLikeAppSecret(access.secret, APP_ACCESS_TOKEN_PREFIX)).toBe(true);
    expect(looksLikeAppSecret(access.secret, APP_REFRESH_TOKEN_PREFIX)).toBe(false);
    expect(looksLikeAppSecret('exoa_short', APP_ACCESS_TOKEN_PREFIX)).toBe(false);
  });
});

describe('PKCE', () => {
  it('accepts the verifier the challenge was made from', () => {
    expect(pkceVerifierMatches(VERIFIER, CHALLENGE)).toBe(true);
  });

  it('refuses another verifier, a short one and a plain challenge', () => {
    expect(pkceVerifierMatches(`${VERIFIER}x`, CHALLENGE)).toBe(false);
    expect(pkceVerifierMatches('too-short', pkceChallengeOf('too-short'))).toBe(false);
    expect(pkceVerifierMatches(VERIFIER, VERIFIER)).toBe(false);
  });

  it('matches the example of RFC 7636 appendix B', () => {
    expect(pkceChallengeOf('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });
});

describe('checkAppAuthorization', () => {
  it('accepts a complete request for either build', () => {
    const release = checkAppAuthorization(request());
    expect(release.ok && release.request.deviceName).toBe('Pixel 8');
    expect(release.ok && release.request.scopes).toEqual(['app']);
    expect(checkAppAuthorization(request({ redirect_uri: DEBUG_REDIRECT })).ok).toBe(true);
  });

  it('never redirects for an unknown client or a redirect that is not registered verbatim', () => {
    for (const redirect of [
      `${RELEASE_REDIRECT}/`,
      `${RELEASE_REDIRECT}?x=1`,
      'io.github.hannapanda.exocortex:/oauth2redirect2',
      'https://exocortex.app/oauth2redirect',
      'io.github.hannapanda.exocortex.evil:/oauth2redirect',
    ]) {
      const check = checkAppAuthorization(request({ redirect_uri: redirect }));
      expect(check).toEqual({ ok: false, problem: 'invalid_redirect_uri', redirectUri: null });
    }
    expect(checkAppAuthorization(request({ client_id: 'other' }))).toEqual({
      ok: false,
      problem: 'unknown_client',
      redirectUri: null,
    });
  });

  it('demands S256, a well-formed challenge, the code flow and the app scope', () => {
    const problem = (overrides: Record<string, string | null>) => {
      const check = checkAppAuthorization(request(overrides));
      return check.ok ? null : check.problem;
    };
    expect(problem({ code_challenge_method: 'plain' })).toBe('invalid_code_challenge');
    expect(problem({ code_challenge_method: null })).toBe('invalid_code_challenge');
    expect(problem({ code_challenge: 'short' })).toBe('invalid_code_challenge');
    expect(problem({ response_type: 'token' })).toBe('unsupported_response_type');
    expect(problem({ scope: 'app admin' })).toBe('invalid_scope');
    expect(problem({ scope: 'openid' })).toBe('invalid_scope');
    expect(problem({ scope: null })).toBeNull();
  });
});

describe('normalizeAppDeviceName', () => {
  it('drops control characters, collapses space, cuts and falls back', () => {
    expect(normalizeAppDeviceName('  Pixel\n\u0007 8  ', 'App')).toBe('Pixel 8');
    expect(normalizeAppDeviceName('', 'App')).toBe('App');
    expect(normalizeAppDeviceName(null, 'App')).toBe('App');
    expect(normalizeAppDeviceName('x'.repeat(200), 'App')).toHaveLength(80);
    expect(normalizeAppDeviceName('👍🏽'.repeat(100), 'App')).toBe('👍🏽'.repeat(80));
  });
});

describe('appRedirectWith', () => {
  it('appends the answer and the state', () => {
    expect(appRedirectWith(RELEASE_REDIRECT, { code: 'c' }, 's t')).toBe(
      `${RELEASE_REDIRECT}?code=c&state=s+t`,
    );
    expect(appRedirectWith(RELEASE_REDIRECT, { error: 'access_denied' }, null)).toBe(
      `${RELEASE_REDIRECT}?error=access_denied`,
    );
  });
});

describe('appTokenMayRequest', () => {
  it('lets the app chat: conversations, files, messages, stopping a run', () => {
    expect(appTokenMayRequest('POST', '/api/ai/conversations')).toBe(true);
    expect(appTokenMayRequest('PATCH', '/api/ai/conversations/c1')).toBe(true);
    expect(appTokenMayRequest('DELETE', '/api/ai/conversations/c1')).toBe(true);
    expect(appTokenMayRequest('POST', '/api/ai/conversations/c1/attachments')).toBe(true);
    expect(appTokenMayRequest('POST', '/api/ai/conversations/c1/messages')).toBe(true);
    expect(appTokenMayRequest('POST', '/api/ai/runs/r1/cancel')).toBe(true);
  });

  it('lets it read, a POST that declares itself a read included', () => {
    expect(appTokenMayRequest('GET', '/api/workspaces')).toBe(true);
    expect(appTokenMayRequest('GET', '/api/ai/runs/r1')).toBe(true);
    // The run's event stream (issue #435) is a read like the run itself.
    expect(requestClassFor('GET', '/api/ai/runs/r1/events')).toBe('read');
    expect(appTokenMayRequest('GET', '/api/ai/runs/r1/events')).toBe(true);
    expect(appTokenMayRequest('GET', '/api/attachments/a1/download')).toBe(true);
    expect(appTokenMayRequest('POST', '/api/workspaces/w/search/query', { readsOnly: true })).toBe(
      true,
    );
  });

  it('refuses the admin class, whatever the method', () => {
    for (const [method, path] of [
      ['GET', '/api/admin/users'],
      ['GET', '/api/me/api-tokens'],
      ['POST', '/api/me/api-tokens'],
      ['GET', '/api/me/connections'],
      ['GET', '/api/me/app-devices'],
      ['DELETE', '/api/me/app-devices/d1'],
      ['POST', '/api/workspaces/w/automations'],
    ] as const) {
      expect(requestClassFor(method, path)).toBe('admin');
      expect(appTokenMayRequest(method, path), `${method} ${path}`).toBe(false);
    }
  });

  it('refuses every way to a further credential and the account itself', () => {
    for (const [method, path] of [
      ['POST', '/api/workspaces/w/attachments/upload-tickets'],
      ['GET', '/api/workspaces/w/attachments/upload-tickets/t'],
      ['POST', '/api/attachments/a/download-tickets'],
      ['GET', '/api/attachments/a/download-url'],
      ['POST', '/api/documents/d/collaboration-ticket'],
      ['POST', '/api/workspaces/w/large-uploads'],
      ['POST', '/api/me/channels/telegram/pairing-code'],
      ['GET', '/api/me/ai-connections'],
      ['GET', '/api/workspaces/w/credentials'],
      ['GET', '/api/me/calendars'],
      ['POST', '/api/me/account-deletion'],
      ['GET', '/api/me/account-deletion/preview'],
      ['POST', '/api/me/data-exports'],
      ['GET', '/api/me/data-exports/e/download'],
      ['PUT', '/api/me/transcription/consent'],
      ['POST', '/api/me/notify'],
      ['GET', '/api/documents/d/shares'],
      ['GET', '/api/me/shares'],
      ['GET', '/api/me/outgoing-shares'],
      ['GET', '/api/documents/d/inherited-shares'],
      ['GET', '/api/workspaces/w/shares'],
      ['PATCH', '/api/shares/s'],
      ['DELETE', '/api/shares/s'],
      ['POST', '/api/documents/d/shares'],
      ['GET', '/api/share/t'],
      ['GET', '/api/share/t/pages/d'],
      ['GET', '/api/share/t/attachments/a'],
    ] as const) {
      expect(appTokenMayRequest(method, path), `${method} ${path}`).toBe(false);
    }
  });

  it('refuses a share route even where it would declare itself a read', () => {
    for (const path of [
      '/api/documents/d/shares',
      '/api/documents/d/inherited-shares',
      '/api/shares/s',
      '/api/workspaces/w/shares',
      '/api/me/shares',
      '/api/me/outgoing-shares',
      '/api/share/t',
      '/api/share/t/pages/d',
      '/api/share/t/attachments/a',
    ]) {
      expect(appTokenMayRequest('POST', path, { readsOnly: true }), path).toBe(false);
    }
  });

  it('names the share routes whole, so an id containing the word is no share route (#437)', () => {
    for (const [method, path] of [
      ['GET', '/api/documents/share-1'],
      ['GET', '/api/documents/myshares/backlinks'],
      ['GET', '/api/workspaces/shared-space/documents'],
      ['GET', '/api/ai/conversations/shares'],
      ['PATCH', '/api/ai/conversations/share'],
      ['POST', '/api/ai/conversations/overshare/messages'],
      ['POST', '/api/ai/runs/inherited-shares/cancel'],
    ] as const) {
      expect(appTokenMayRequest(method, path), `${method} ${path}`).toBe(true);
    }
    // The same id in a share route's place is still that share route.
    expect(appTokenMayRequest('GET', '/api/documents/share-1/shares')).toBe(false);
    expect(appTokenMayRequest('GET', '/api/workspaces/shared-space/shares')).toBe(false);
  });

  it('refuses every write nobody listed: pages, approvals, proposals, other chat routes', () => {
    for (const [method, path] of [
      ['POST', '/api/workspaces/w/documents'],
      ['POST', '/api/documents/d/content'],
      ['POST', '/api/attention/a/resolve'],
      ['POST', '/api/changesets/c/apply'],
      ['POST', '/api/workspaces/w/changesets'],
      ['DELETE', '/api/ai/conversations/c1/permanent'],
      ['POST', '/api/ai/conversations/c1/to-page'],
      ['POST', '/api/ai/runs'],
      ['POST', '/api/ai/runs/r1/revert'],
      ['POST', '/api/ai/transcriptions'],
      ['POST', '/api/workspaces/w/attachments'],
      ['DELETE', '/api/attachments/a'],
      ['POST', '/api/work-items/w/notes'],
    ] as const) {
      expect(appTokenMayRequest(method, path), `${method} ${path}`).toBe(false);
    }
  });
});
