import { z } from 'zod';

import { idSchema, isoDateTimeSchema } from './primitives';

/**
 * Calendar synchronisation. A mirrored calendar is an ordinary database
 * (ADR-011): the collection is a `COLLECTION` document, every appointment is a
 * `PAGE` row underneath it, and the appointment's time is a DATE property with
 * `isRange: true` (see `databaseDatePropertyConfigSchema`).
 *
 * The deployment's own account names an environment key; the secret lives in
 * Infisical and reaches the worker through the `.env` (deploy/README.md). A
 * person's own account sends its password inward once and never gets it back
 * (issue #379, below).
 */

export const calendarProviderSchema = z.enum(['CALDAV', 'GOOGLE']);
export type CalendarProvider = z.infer<typeof calendarProviderSchema>;

export const calendarSyncDirectionSchema = z.enum(['PULL', 'PUSH', 'BOTH']);
export type CalendarSyncDirection = z.infer<typeof calendarSyncDirectionSchema>;

export const calendarEventOriginSchema = z.enum(['LOCAL', 'REMOTE']);
export type CalendarEventOrigin = z.infer<typeof calendarEventOriginSchema>;

/**
 * Which property of the mirror database receives which iCalendar field.
 *
 * A JSON column validated at the boundary, the same pattern as
 * `DatabaseView.config`: the set of mapped fields grows as the sync learns more
 * of iCalendar, and a new field must not need a migration. Every entry is
 * nullable because a mirror is still useful without it -- a calendar with no
 * "Ort" column simply drops LOCATION rather than failing to sync.
 */
export const calendarLinkPropertyMapSchema = z.object({
  /** DATE property with `isRange: true`. Receives start, end and allDay. */
  date: idSchema.nullable().default(null),
  location: idSchema.nullable().default(null),
  description: idSchema.nullable().default(null),
  /**
   * Receives ORGANIZER. Empty for an event created here; filled means the event
   * came from an invitation and is not ours to rewrite.
   */
  organizer: idSchema.nullable().default(null),
  /** Receives our own PARTSTAT. Read-only until ITIP replies exist. */
  participation: idSchema.nullable().default(null),
  /** Receives the raw RRULE, so a recurring event is recognisable as one. */
  recurrence: idSchema.nullable().default(null),
  /** VTODO only: DUE. */
  due: idSchema.nullable().default(null),
  /** VTODO only: STATUS. */
  status: idSchema.nullable().default(null),
});
export type CalendarLinkPropertyMap = z.infer<typeof calendarLinkPropertyMapSchema>;

/** Never throws: an unparsable bag degrades to "nothing mapped". */
export function parseCalendarLinkPropertyMap(
  value: Record<string, unknown> | null | undefined,
): CalendarLinkPropertyMap {
  const parsed = calendarLinkPropertyMapSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : calendarLinkPropertyMapSchema.parse({});
}

/**
 * German column names the provisioning step creates and then looks up by.
 *
 * Names rather than a fixed order, so a human may reorder or hide the columns
 * without breaking the sync, and renaming one only costs that one field until
 * the link's `propertyMap` is repaired.
 */
export const CALENDAR_PROPERTY_NAMES = {
  date: 'Zeitraum',
  location: 'Ort',
  description: 'Beschreibung',
  organizer: 'Organisator',
  participation: 'Teilnahme',
  recurrence: 'Wiederholung',
  due: 'Fällig am',
  status: 'Status',
} as const satisfies Record<keyof CalendarLinkPropertyMap, string>;

export const calendarComponentSchema = z.enum(['VEVENT', 'VTODO']);
export type CalendarComponent = z.infer<typeof calendarComponentSchema>;

/*
 * A person's own calendar accounts (issue #379, ADR-109).
 *
 * The password travels inward only: it is part of a request that tests or
 * stores a connection, and no response schema below has a field that could
 * carry it back. An account answers with its address and login, which are
 * not secrets, and with whether it is the person's own or the deployment's.
 */

const calendarAddressSchema = z
  .url()
  .max(2000)
  // Basic authentication sends the password with every request, so a plain
  // `http` address would hand it to whoever is on the path.
  .refine((value) => value.startsWith('https://'), { message: 'https_required' });

/** What a connection needs: the server's address, the login and the password. */
export const calendarConnectionCredentialsSchema = z.object({
  baseUrl: calendarAddressSchema,
  username: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(1000),
});
export type CalendarConnectionCredentials = z.infer<typeof calendarConnectionCredentialsSchema>;

/**
 * Why a connection did not work, in words a person can act on:
 * `auth` the login or password, `address` an address that is not public or
 * not `https`, `redirect` a server sending the request to another host,
 * `unreachable` nothing answered in time, `not_caldav` something answered
 * that is not a calendar server.
 */
export const calendarConnectionProblemSchema = z.enum([
  'auth',
  'address',
  'redirect',
  'unreachable',
  'not_caldav',
]);
export type CalendarConnectionProblem = z.infer<typeof calendarConnectionProblemSchema>;

export const calendarConnectionTestResponseSchema = z.object({
  ok: z.boolean(),
  problem: calendarConnectionProblemSchema.nullable(),
  /** The calendars that would be mirrored, one entry per component. */
  calendars: z.array(z.object({ name: z.string(), component: calendarComponentSchema })),
});
export type CalendarConnectionTestResponse = z.infer<typeof calendarConnectionTestResponseSchema>;

export const connectCalendarAccountRequestSchema = calendarConnectionCredentialsSchema.extend({
  /** Where the mirror databases are created. The person must be able to create pages there. */
  workspaceId: idSchema,
  displayName: z.string().trim().min(1).max(120).optional(),
});
export type ConnectCalendarAccountRequest = z.infer<typeof connectCalendarAccountRequestSchema>;

/**
 * A change to one's own account. Changing the address or the login needs the
 * password again: otherwise whoever holds a session could point the stored
 * password at a server of their own and read it there.
 */
export const updateCalendarAccountFieldsSchema = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  baseUrl: calendarAddressSchema.optional(),
  username: z.string().trim().min(1).max(320).optional(),
  password: z.string().min(1).max(1000).optional(),
});

/** Whether a change names a new address or login without the password that goes with it. */
export function calendarUpdateLacksPassword(value: {
  baseUrl?: string;
  username?: string;
  password?: string;
}): boolean {
  return (
    (value.baseUrl !== undefined || value.username !== undefined) && value.password === undefined
  );
}

export const updateCalendarAccountRequestSchema = updateCalendarAccountFieldsSchema.refine(
  (value) => !calendarUpdateLacksPassword(value),
  { message: 'password_required', path: ['password'] },
);
export type UpdateCalendarAccountRequest = z.infer<typeof updateCalendarAccountRequestSchema>;

export const calendarAccountSourceSchema = z.enum(['personal', 'deployment']);
export type CalendarAccountSource = z.infer<typeof calendarAccountSourceSchema>;

export const calendarAccountCalendarSchema = z.object({
  id: idSchema,
  name: z.string(),
  component: calendarComponentSchema,
  /** The database the appointments are mirrored into. */
  documentId: idSchema,
  enabled: z.boolean(),
  direction: calendarSyncDirectionSchema,
  lastSyncedAt: isoDateTimeSchema.nullable(),
  lastError: z.string().nullable(),
});
export type CalendarAccountCalendar = z.infer<typeof calendarAccountCalendarSchema>;

export const calendarAccountSchema = z.object({
  id: idSchema,
  /** `deployment` is the server's own connection, read-only here. */
  source: calendarAccountSourceSchema,
  provider: calendarProviderSchema,
  displayName: z.string(),
  baseUrl: z.string().nullable(),
  username: z.string(),
  workspaceId: idSchema,
  workspaceName: z.string().nullable(),
  enabled: z.boolean(),
  lastSyncedAt: isoDateTimeSchema.nullable(),
  lastError: z.string().nullable(),
  createdAt: isoDateTimeSchema,
  calendars: z.array(calendarAccountCalendarSchema),
});
export type CalendarAccount = z.infer<typeof calendarAccountSchema>;

export const calendarAccountListResponseSchema = z.object({
  accounts: z.array(calendarAccountSchema),
});
export type CalendarAccountListResponse = z.infer<typeof calendarAccountListResponseSchema>;

export const calendarAccountResponseSchema = z.object({ account: calendarAccountSchema });
export type CalendarAccountResponse = z.infer<typeof calendarAccountResponseSchema>;

export const deleteCalendarAccountResponseSchema = z.object({
  deleted: z.literal(true),
  /** The mirror databases, which stay as ordinary pages and are no longer kept current. */
  keptDocumentIds: z.array(idSchema),
});
export type DeleteCalendarAccountResponse = z.infer<typeof deleteCalendarAccountResponseSchema>;

export const calendarAccountSyncResponseSchema = z.object({ queued: z.literal(true) });
export type CalendarAccountSyncResponse = z.infer<typeof calendarAccountSyncResponseSchema>;

/**
 * The additional authenticated data a person's calendar password is
 * encrypted under: owner, address and login. A row whose address was changed
 * behind the API's back, or moved to another person, no longer decrypts, so
 * the stored password can only ever be sent where its owner sent it.
 */
export function calendarSecretPurpose(input: {
  userId: string;
  baseUrl: string;
  username: string;
}): string {
  return `calendar-account:${input.userId}:${input.baseUrl}:${input.username}`;
}
