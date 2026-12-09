import { decryptCredential } from '@exocortex/auth';
import { calendarSecretPurpose } from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';

/**
 * Which environment key a calendar account's credentials may be read from.
 *
 * The indirection is the point of `credentialRef`: rotating a password never
 * touches the row. But a dynamic env lookup driven by a database value is also
 * a way to read *any* variable, and whatever it reads is sent to a remote
 * server in an Authorization header -- so a hand-edited row pointing at
 * `DATABASE_URL` would exfiltrate it. The pattern is the boundary that stops
 * that, and it is checked here rather than at write time because this is the
 * only place that dereferences the name.
 */
const CREDENTIAL_REF_PATTERN = /^[A-Z][A-Z0-9_]*_(PASSWORD|TOKEN|SECRET)$/;

export interface CalendarAccountCredentialsRef {
  provider: string;
  userId: string;
  username: string;
  credentialRef: string | null;
  baseUrl: string | null;
  secretCiphertext: string | null;
  secretIv: string | null;
  secretAuthTag: string | null;
  secretKeyVersion: number | null;
}

export interface CalendarCredentials {
  baseUrl: string;
  username: string;
  password: string;
  /**
   * A person connected this account themselves (issue #379, ADR-109). Its
   * address is theirs to choose, so it is reached only through the guarded
   * fetch, and its reminders go to its owner alone.
   */
  personal: boolean;
}

/** Whether an account is one a person connected, rather than the deployment's. */
export function isPersonalCalendarAccount(account: { credentialRef: string | null }): boolean {
  return account.credentialRef === null;
}

/**
 * Resolves an account's credentials, or null when they cannot be had: for
 * the deployment's account a reference that is not an allowed key, an empty
 * variable or no known address; for a person's own a password that does not
 * decrypt or a deployment without an encryption key (split out of
 * `runtime.ts`, issue #97).
 */
export function createCalendarCredentialResolver(input: {
  environment: Readonly<Record<string, string | undefined>>;
  defaultBaseUrl: string | undefined;
  /** `CREDENTIAL_ENCRYPTION_KEY`, parsed; null when the deployment has none. */
  encryptionKey: Buffer | null;
  logger: Logger;
}): (account: CalendarAccountCredentialsRef) => CalendarCredentials | null {
  return (account) => {
    if (account.credentialRef === null) return personalCredentials(input, account);
    if (!CREDENTIAL_REF_PATTERN.test(account.credentialRef)) {
      input.logger.error('Calendar account credentialRef is not an allowed environment key', {
        credentialRef: account.credentialRef,
      });
      return null;
    }
    const password = input.environment[account.credentialRef];
    const baseUrl = account.baseUrl ?? input.defaultBaseUrl ?? null;
    if (password === undefined || password.trim().length === 0 || baseUrl === null) return null;
    return { baseUrl, username: account.username, password, personal: false };
  };
}

function personalCredentials(
  input: { encryptionKey: Buffer | null; logger: Logger },
  account: CalendarAccountCredentialsRef,
): CalendarCredentials | null {
  const { secretCiphertext, secretIv, secretAuthTag, secretKeyVersion, baseUrl } = account;
  if (
    input.encryptionKey === null ||
    baseUrl === null ||
    secretCiphertext === null ||
    secretIv === null ||
    secretAuthTag === null ||
    secretKeyVersion === null
  ) {
    return null;
  }
  try {
    const password = decryptCredential({
      key: input.encryptionKey,
      purpose: calendarSecretPurpose({
        userId: account.userId,
        baseUrl,
        username: account.username,
      }),
      record: {
        ciphertext: secretCiphertext,
        iv: secretIv,
        authTag: secretAuthTag,
        keyVersion: secretKeyVersion,
      },
    });
    return { baseUrl, username: account.username, password, personal: true };
  } catch (error) {
    // The reason only: the cipher's message names no secret, and nothing
    // else about the row belongs in a log line.
    input.logger.warn('Calendar account password could not be decrypted', {
      reason: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
