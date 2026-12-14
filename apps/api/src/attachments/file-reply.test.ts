import { Readable } from 'node:stream';

import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type ObjectStorage } from '@exocortex/storage';

import { openStoredFile, rangeRequestOf, sendStoredFile } from './file-reply';

const BODY = Buffer.from('0123456789abcdefghij');

/** Only the read the reply makes; everything else is never called. */
const storage = {
  getObject: ({ range }: { key: string; range?: { start: number; end: number } }) =>
    Promise.resolve(
      Readable.from([range === undefined ? BODY : BODY.subarray(range.start, range.end + 1)]),
    ),
} as unknown as ObjectStorage;

const app = Fastify();
app.get('/file', async (request, reply) => {
  const file = await openStoredFile(
    storage,
    { storageKey: 'k', filename: 'film.mp4', mimeType: 'video/mp4', byteSize: BODY.byteLength },
    rangeRequestOf(request.headers),
  );
  sendStoredFile(reply, file, 'attachment');
  return reply;
});

beforeAll(async () => {
  await app.ready();
});
afterAll(async () => {
  await app.close();
});

describe('sendStoredFile', () => {
  it('sends the whole file and says that ranges are understood', async () => {
    const response = await app.inject({ method: 'GET', url: '/file' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['accept-ranges']).toBe('bytes');
    expect(response.headers['content-length']).toBe('20');
    expect(response.body).toBe(BODY.toString());
  });

  it('answers a range with 206, its bytes and where they sit', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/file',
      headers: { range: 'bytes=10-' },
    });
    expect(response.statusCode).toBe(206);
    expect(response.headers['content-range']).toBe('bytes 10-19/20');
    expect(response.headers['content-length']).toBe('10');
    expect(response.headers['content-type']).toBe('video/mp4');
    expect(response.headers['content-security-policy']).toBeDefined();
    expect(response.body).toBe('abcdefghij');
  });

  it('answers a range past the end with 416 and the size', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/file',
      headers: { range: 'bytes=20-' },
    });
    expect(response.statusCode).toBe(416);
    expect(response.headers['content-range']).toBe('bytes */20');
    expect(response.body).toBe('');
  });
});
