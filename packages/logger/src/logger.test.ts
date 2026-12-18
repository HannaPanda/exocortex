import { Writable } from 'node:stream';

import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { createCorrelationId, createLogger } from './logger';
import { REDACTED_PATHS, REDACTION_PLACEHOLDER, scrubSecretValues } from './redaction';

/**
 * The redaction list is the security-relevant part of the logger, so it is
 * asserted directly against a pino instance configured the same way as
 * `createLogger`.
 */
function captureLine(payload: Record<string, unknown>): Record<string, unknown> {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk));
      callback();
    },
  });
  const logger = pino(
    { redact: { paths: [...REDACTED_PATHS], censor: REDACTION_PLACEHOLDER, remove: false } },
    stream,
  );
  logger.info(payload, 'test');
  return JSON.parse(lines[0]!) as Record<string, unknown>;
}

describe('log redaction', () => {
  it('redacts passwords and session tokens', () => {
    const line = captureLine({ password: 'hunter2', sessionToken: 'abc', userId: 'user_1' });
    expect(line.password).toBe(REDACTION_PLACEHOLDER);
    expect(line.sessionToken).toBe(REDACTION_PLACEHOLDER);
    expect(line.userId).toBe('user_1');
  });

  it('redacts document payloads so contents never reach logs', () => {
    const line = captureLine({ markdown: '# secret notes', plainText: 'secret', documentId: 'd1' });
    expect(line.markdown).toBe(REDACTION_PLACEHOLDER);
    expect(line.plainText).toBe(REDACTION_PLACEHOLDER);
    expect(line.documentId).toBe('d1');
  });

  it('redacts collaboration tickets', () => {
    const line = captureLine({ ticket: 'signed.payload.value' });
    expect(line.ticket).toBe(REDACTION_PLACEHOLDER);
  });

  it('cuts a bot token out of any string, the way a request path would carry it (issue #211)', () => {
    // Built at run time, so no token-shaped literal sits in the repository.
    const token = `${'7'.repeat(9)}:${'Ab_c-'.repeat(7)}`;
    const text = `request to https://api.example/bot${token}/sendMessage failed`;
    expect(scrubSecretValues(text)).not.toContain(token);
    expect(scrubSecretValues(text)).toContain('[redacted]');
    expect(scrubSecretValues('run 1234 of 5678 finished')).toBe('run 1234 of 5678 finished');
  });
});

describe('createLogger', () => {
  it('cuts the bot token out of a file download address in an error, its stack and its cause (issue #211)', () => {
    const token = `${'8'.repeat(9)}:${'Xy_z-'.repeat(7)}`;
    const address = `https://api.telegram.org/file/bot${token}/documents/file_3.pdf`;
    const lines: string[] = [];
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(String(chunk));
        callback();
      },
    });
    const logger = createLogger({ name: 'test', pretty: false, destination });
    const error = new Error(`GET ${address} failed`, {
      cause: new Error(`connect ETIMEDOUT for ${address}`),
    });
    logger.error(`Download of ${address} failed`, error, { updateRowId: 'u1' });
    logger.warn(`retrying ${address}`);
    const written = lines.join('');
    expect(written).not.toContain(token);
    expect(written).toContain('[redacted]');
    expect(written).toContain('documents/file_3.pdf');
    expect(lines).toHaveLength(2);
  });
});

describe('createCorrelationId', () => {
  it('creates unique identifiers', () => {
    expect(createCorrelationId()).not.toBe(createCorrelationId());
  });
});
