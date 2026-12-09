import { describe, expect, it } from 'vitest';

import { encryptCredential } from '@exocortex/auth';
import { calendarSecretPurpose } from '@exocortex/contracts';
import { createLogger } from '@exocortex/logger';

import { createCalendarCredentialResolver } from './credentials';

const logger = createLogger({ name: 'worker-test', level: 'silent' });

const account = {
  provider: 'caldav',
  userId: 'user-000001',
  username: 'johanna',
  credentialRef: 'MAILBOX_CALDAV_PASSWORD' as string | null,
  baseUrl: null as string | null,
  secretCiphertext: null,
  secretIv: null,
  secretAuthTag: null,
  secretKeyVersion: null,
};

const encryptionKey = Buffer.alloc(32, 7);

describe('createCalendarCredentialResolver', () => {
  const resolve = createCalendarCredentialResolver({
    environment: {
      MAILBOX_CALDAV_PASSWORD: 'geheim',
      DATABASE_URL: 'postgres://user:pw@host/db',
      EMPTY_PASSWORD: '   ',
    },
    defaultBaseUrl: 'https://dav.example.org',
    encryptionKey,
    logger,
  });

  it('reads the password from the named variable and falls back to the default address', () => {
    expect(resolve(account)).toEqual({
      baseUrl: 'https://dav.example.org',
      username: 'johanna',
      password: 'geheim',
      personal: false,
    });
  });

  it('prefers the address stored on the account', () => {
    expect(resolve({ ...account, baseUrl: 'https://other.example.org' })?.baseUrl).toBe(
      'https://other.example.org',
    );
  });

  it('refuses a reference that is not a password, token or secret', () => {
    // The row decides which variable is read and the value goes out in an
    // Authorization header, so this is what keeps DATABASE_URL at home.
    expect(resolve({ ...account, credentialRef: 'DATABASE_URL' })).toBeNull();
    expect(resolve({ ...account, credentialRef: 'mailbox_caldav_password' })).toBeNull();
  });

  it('answers null for an empty variable or when no address is known', () => {
    expect(resolve({ ...account, credentialRef: 'EMPTY_PASSWORD' })).toBeNull();
    const withoutDefault = createCalendarCredentialResolver({
      environment: { MAILBOX_CALDAV_PASSWORD: 'geheim' },
      defaultBaseUrl: undefined,
      encryptionKey: null,
      logger,
    });
    expect(withoutDefault(account)).toBeNull();
  });

  describe('an account a person connected (issue #379)', () => {
    const baseUrl = 'https://cloud.example.org/remote.php/dav/';
    const record = encryptCredential({
      key: encryptionKey,
      purpose: calendarSecretPurpose({ userId: account.userId, baseUrl, username: 'johanna' }),
      plaintext: 'eigenes-passwort',
    });
    const personal = {
      ...account,
      credentialRef: null,
      baseUrl,
      secretCiphertext: record.ciphertext,
      secretIv: record.iv,
      secretAuthTag: record.authTag,
      secretKeyVersion: record.keyVersion,
    };

    it('decrypts the stored password and says the account is personal', () => {
      expect(resolve(personal)).toEqual({
        baseUrl,
        username: 'johanna',
        password: 'eigenes-passwort',
        personal: true,
      });
    });

    it('refuses a row whose address was changed without the password', () => {
      // The address is part of what the password was encrypted under, so a
      // row pointed at another server cannot send it there.
      expect(resolve({ ...personal, baseUrl: 'https://evil.example.org/' })).toBeNull();
      expect(resolve({ ...personal, userId: 'user-000002' })).toBeNull();
    });

    it('answers null without an encryption key', () => {
      const keyless = createCalendarCredentialResolver({
        environment: {},
        defaultBaseUrl: undefined,
        encryptionKey: null,
        logger,
      });
      expect(keyless(personal)).toBeNull();
    });
  });
});
