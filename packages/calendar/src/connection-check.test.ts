import { describe, expect, it } from 'vitest';

import { createLogger } from '@exocortex/logger';

import { checkCalendarConnection } from './connection-check';
import { DavClient, type FetchLike } from './dav-client';

const logger = createLogger({ name: 'calendar-test', level: 'silent' });

const PRINCIPAL = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:"><d:response><d:href>/remote.php/dav/</d:href>
<d:propstat><d:prop><d:current-user-principal><d:href>/remote.php/dav/principals/users/anna/</d:href></d:current-user-principal></d:prop>
<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;

const HOME = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/remote.php/dav/principals/users/anna/</d:href>
<d:propstat><d:prop><c:calendar-home-set><d:href>/remote.php/dav/calendars/anna/</d:href></c:calendar-home-set></d:prop>
<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;

const COLLECTIONS = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
<d:response><d:href>/remote.php/dav/calendars/anna/</d:href>
<d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
<d:response><d:href>/remote.php/dav/calendars/anna/personal/</d:href>
<d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Persönlich</d:displayname>
<c:supported-calendar-component-set><c:comp name="VEVENT"/><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop>
<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
<d:response><d:href>/remote.php/dav/calendars/anna/inbox/</d:href>
<d:propstat><d:prop><d:resourcetype><d:collection/><c:schedule-inbox/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
</d:multistatus>`;

type Step =
  { status?: number; body?: string; location?: string } | { throws: Error & { code?: string } };

function serverFrom(script: Step[]): { fetchImpl: FetchLike; urls: string[] } {
  const urls: string[] = [];
  let index = 0;
  const fetchImpl: FetchLike = async (url) => {
    urls.push(url);
    const step = script[index] ?? { status: 500 };
    index += 1;
    if ('throws' in step) throw step.throws;
    return {
      status: step.status ?? 207,
      text: async () => step.body ?? '',
      headers: { get: (name) => (name === 'location' ? (step.location ?? null) : null) },
    };
  };
  return { fetchImpl, urls };
}

function dav(fetchImpl: FetchLike): DavClient {
  return new DavClient({
    credentials: {
      baseUrl: 'https://cloud.example.org/remote.php/dav/',
      username: 'anna',
      password: 'geheim',
    },
    logger,
    fetchImpl,
  });
}

describe('checkCalendarConnection (issue #379)', () => {
  it('starts discovery at the configured path and lists what would be mirrored', async () => {
    const server = serverFrom([{ body: PRINCIPAL }, { body: HOME }, { body: COLLECTIONS }]);
    const result = await checkCalendarConnection(dav(server.fetchImpl));
    expect(server.urls[0]).toBe('https://cloud.example.org/remote.php/dav/');
    expect(result).toEqual({
      ok: true,
      calendars: [
        { name: 'Persönlich', component: 'VEVENT' },
        { name: 'Persönlich', component: 'VTODO' },
      ],
    });
  });

  it('follows a redirect that stays on the same host', async () => {
    const server = serverFrom([
      { status: 301, location: '/dav/' },
      { body: PRINCIPAL },
      { body: HOME },
      { body: COLLECTIONS },
    ]);
    const result = await checkCalendarConnection(dav(server.fetchImpl));
    expect(result.ok).toBe(true);
    expect(server.urls[1]).toBe('https://cloud.example.org/dav/');
  });

  it('refuses a redirect to another host, so the password does not follow it', async () => {
    const server = serverFrom([{ status: 302, location: 'https://elsewhere.example.net/dav/' }]);
    expect(await checkCalendarConnection(dav(server.fetchImpl))).toEqual({
      ok: false,
      problem: 'redirect',
    });
    expect(server.urls).toHaveLength(1);
  });

  it('names a refused login, a refused address and a server that does not answer', async () => {
    expect(await checkCalendarConnection(dav(serverFrom([{ status: 401 }]).fetchImpl))).toEqual({
      ok: false,
      problem: 'auth',
    });
    const refused = Object.assign(new Error('Address refused'), { code: 'EREFUSEDADDRESS' });
    expect(await checkCalendarConnection(dav(serverFrom([{ throws: refused }]).fetchImpl))).toEqual(
      { ok: false, problem: 'address' },
    );
    expect(
      await checkCalendarConnection(
        dav(serverFrom([{ throws: new Error('ECONNREFUSED') }]).fetchImpl),
      ),
    ).toEqual({ ok: false, problem: 'unreachable' });
  });

  it('calls an answer that is not CalDAV by that name', async () => {
    const server = serverFrom([{ status: 200, body: '<html>Login</html>' }]);
    expect(await checkCalendarConnection(dav(server.fetchImpl))).toEqual({
      ok: false,
      problem: 'not_caldav',
    });
  });
});
