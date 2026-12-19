import { describe, expect, it } from 'vitest';

import { AUTH_BASE_PATH } from './auth';
import {
  isOAuthClientRegistrationPath,
  OAUTH_CLIENT_REGISTRATION_MAX_BYTES,
  OAUTH_CLIENT_REGISTRATION_PATH,
  oauthClientRegistrationProblem,
} from './oauth-client-registration';

/**
 * Open client registration is bounded in size and count (issue #421). The
 * end-to-end half, the limits answered by the running API in front of Better
 * Auth, is in `apps/api/src/security/response-contracts.integration.test.ts`.
 */

/** What ChatGPT sends, give or take its redirect address. */
const REAL_REGISTRATION = {
  client_name: 'ChatGPT',
  redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
  scope: 'openid profile email offline_access',
};

describe('isOAuthClientRegistrationPath', () => {
  it('names the endpoint under the auth base path', () => {
    expect(OAUTH_CLIENT_REGISTRATION_PATH).toBe(`${AUTH_BASE_PATH}/oauth2/register`);
  });

  it('recognises every spelling of the same endpoint', () => {
    for (const path of [
      '/api/auth/oauth2/register',
      '/api/auth/oauth2/register/',
      '/api//auth/oauth2//register',
      '/api/auth/oauth2/regist%65r',
      '/api/auth/oauth2%2Fregister',
    ]) {
      expect(isOAuthClientRegistrationPath(path), path).toBe(true);
    }
  });

  it('leaves every other endpoint alone', () => {
    for (const path of [
      '/api/auth/oauth2/token',
      '/api/auth/oauth2/register-other',
      '/api/auth/oauth2/registe',
      '/oauth2/register',
      '/api/auth/oauth2/%E0%A4%A',
    ]) {
      expect(isOAuthClientRegistrationPath(path), path).toBe(false);
    }
  });
});

describe('oauthClientRegistrationProblem', () => {
  it('lets a real client registration through', () => {
    expect(oauthClientRegistrationProblem(REAL_REGISTRATION)).toBeNull();
    expect(JSON.stringify(REAL_REGISTRATION).length).toBeLessThan(
      OAUTH_CLIENT_REGISTRATION_MAX_BYTES / 10,
    );
  });

  it('refuses a field longer than its bound, and names the field only', () => {
    const problem = oauthClientRegistrationProblem({
      ...REAL_REGISTRATION,
      client_name: 'x'.repeat(201),
    });
    expect(problem).toContain('client_name');
    expect(problem).not.toContain('xxxx');
    expect(
      oauthClientRegistrationProblem({ ...REAL_REGISTRATION, logo_uri: 'x'.repeat(2049) }),
    ).toContain('logo_uri');
    expect(
      oauthClientRegistrationProblem({
        ...REAL_REGISTRATION,
        software_statement: 'x'.repeat(4097),
      }),
    ).toContain('software_statement');
  });

  it('refuses a list with too many entries or too long an entry', () => {
    expect(
      oauthClientRegistrationProblem({
        ...REAL_REGISTRATION,
        redirect_uris: Array.from({ length: 11 }, (_, index) => `https://c.example/${index}`),
      }),
    ).toContain('redirect_uris');
    expect(
      oauthClientRegistrationProblem({
        ...REAL_REGISTRATION,
        redirect_uris: [`https://c.example/${'x'.repeat(2048)}`],
      }),
    ).toContain('redirect_uris');
    expect(
      oauthClientRegistrationProblem({
        ...REAL_REGISTRATION,
        contacts: ['a@b.example', 'c@d.example', 'e@f.example', 'g@h.example', 'i@j.example', 'k'],
      }),
    ).toContain('contacts');
  });

  it('bounds a field it does not know as it bounds an address', () => {
    expect(
      oauthClientRegistrationProblem({ ...REAL_REGISTRATION, extension: 'x'.repeat(2049) }),
    ).toContain('extension');
    expect(
      oauthClientRegistrationProblem({ ...REAL_REGISTRATION, extensions: Array(11).fill('x') }),
    ).toContain('extensions');
  });

  it('bounds the keys of a jwks document', () => {
    expect(
      oauthClientRegistrationProblem({
        ...REAL_REGISTRATION,
        jwks: { keys: Array.from({ length: 6 }, () => ({ kty: 'OKP' })) },
      }),
    ).toContain('jwks');
  });

  it('leaves a body that is no object to the plugin', () => {
    expect(oauthClientRegistrationProblem(undefined)).toBeNull();
    expect(oauthClientRegistrationProblem('text')).toBeNull();
    expect(oauthClientRegistrationProblem([1, 2, 3])).toBeNull();
  });
});
