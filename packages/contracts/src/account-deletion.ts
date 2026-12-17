import { z } from 'zod';

import { idSchema, isoDateTimeSchema } from './primitives';

/**
 * Deleting an account (issue #150 stage 2, ADR-131).
 *
 * A deletion is asked for by the person in the settings dialog ("Meine
 * Daten") or by an admin, locks the account at once and is carried out by the
 * `account-deletion` job once the grace period is over. Only an admin can take
 * it back while it waits. What happens to which data is the rule set below,
 * described for people in `docs/privacy-data-lifecycle.md`.
 */

/** How long a requested deletion waits before the job runs, in days. */
export const ACCOUNT_DELETION_GRACE_DAYS = 7;

/**
 * How recent a sign-in has to be for an account without a password to
 * confirm its own deletion, in minutes. An account with a password confirms
 * with the password instead.
 */
export const ACCOUNT_DELETION_FRESH_SESSION_MINUTES = 10;

/** How often the job retries a deletion that failed before an admin has to look. */
export const ACCOUNT_DELETION_MAX_ATTEMPTS = 5;

/**
 * The account every authored row in a shared workspace points at once its
 * author is deleted. A real `user` row (the author columns are required),
 * created by the job the first time it is needed, disabled, without a login
 * method and kept out of every list of accounts.
 */
export const DELETED_ACCOUNT_USER_ID = 'deleted-account-placeholder';
export const DELETED_ACCOUNT_EMAIL = 'deleted-account@exocortex.invalid';
/**
 * The placeholder's name as stored. It is data on a row rather than interface
 * text, and a row has one value: German, the catalogue's source language.
 */
export const DELETED_ACCOUNT_NAME = 'Gelöschtes Konto';

/**
 * The content rules, as one constant so the job, the preview and the
 * documentation say the same thing (issue #150: "Standard, von Johanna noch
 * zu bestätigen"). Changing one is a decision recorded in ADR-131.
 *
 * - `soleMemberWorkspaces`: a workspace whose only member is the person is
 *   deleted with everything in it (pages, Yjs state, snapshots, files and
 *   their objects, search index, embeddings, passages, chats, runs, memory).
 * - `sharedContent`: in a workspace with other members, pages, comments,
 *   files, saved searches and the shares the person granted stay; their
 *   author becomes `DELETED_ACCOUNT_USER_ID`.
 * - `soleOwnerOfShared`: a deletion is refused while the person is the only
 *   OWNER of a workspace that has other members.
 * - `personalData`: preferences, devices, calendar accounts, own AI
 *   connections, tokens, OAuth grants, shares to the person, own chats and
 *   their pictures, favourites, exports, notification preferences and agent
 *   messages are deleted.
 * - `auditLog`: the deletion row is the receipt (ids and dates, no address);
 *   the person's address is taken out of invitation entries.
 */
export const ACCOUNT_DELETION_RULES = {
  soleMemberWorkspaces: 'delete',
  sharedContent: 'pseudonymise',
  soleOwnerOfShared: 'refuse',
  personalData: 'delete',
  auditLog: 'receipt_without_address',
} as const;

export const ACCOUNT_DELETION_STATUSES = [
  'scheduled',
  'running',
  'blocked',
  'failed',
  'done',
  'cancelled',
] as const;
export const accountDeletionStatusSchema = z.enum(ACCOUNT_DELETION_STATUSES);
export type AccountDeletionStatus = z.infer<typeof accountDeletionStatusSchema>;

/** Who asked: the person in their settings, or an admin for them. */
export const accountDeletionOriginSchema = z.enum(['self', 'admin']);
export type AccountDeletionOrigin = z.infer<typeof accountDeletionOriginSchema>;

/**
 * The job's steps, in the order it runs them. Each is idempotent and is
 * recorded on the row when it is done, so a worker that stops halfway resumes
 * at the next one instead of repeating the rest. Stored objects always go
 * before the rows that name them.
 */
export const ACCOUNT_DELETION_STEPS = [
  'lock',
  'exports',
  'conversations',
  'sole_workspaces',
  'queues',
  'pseudonymise',
  'audit',
  'account',
] as const;
export const accountDeletionStepSchema = z.enum(ACCOUNT_DELETION_STEPS);
export type AccountDeletionStep = z.infer<typeof accountDeletionStepSchema>;

export const accountDeletionWorkspaceSchema = z.object({
  id: idSchema,
  name: z.string(),
});
export type AccountDeletionWorkspace = z.infer<typeof accountDeletionWorkspaceSchema>;

export const accountDeletionSchema = z.object({
  id: idSchema,
  /** The account; after the job it names a row that no longer exists. */
  userId: idSchema,
  origin: accountDeletionOriginSchema,
  /** Who asked; the person themselves for `self`. */
  requestedById: idSchema.nullable(),
  status: accountDeletionStatusSchema,
  requestedAt: isoDateTimeSchema,
  /** When the job may run: the end of the grace period, or the request for an immediate one. */
  scheduledFor: isoDateTimeSchema,
  startedAt: isoDateTimeSchema.nullable(),
  finishedAt: isoDateTimeSchema.nullable(),
  cancelledAt: isoDateTimeSchema.nullable(),
  completedSteps: z.array(accountDeletionStepSchema),
  attempts: z.number().int().nonnegative(),
  /** Why it is blocked or failed: `account_deletion_sole_owner`, `failed`. */
  errorCode: z.string().nullable(),
  /** For `account_deletion_sole_owner`: the workspaces that need another owner first. */
  blockingWorkspaces: z.array(accountDeletionWorkspaceSchema),
  /** What the job removed or kept, by kind, once it ran. */
  counts: z.record(z.string(), z.number().int().nonnegative()).nullable(),
  /**
   * Name and address while the account still exists, for the admin list.
   * `null` once it is deleted: the receipt keeps no address.
   */
  account: z.object({ name: z.string(), email: z.string() }).nullable(),
});
export type AccountDeletion = z.infer<typeof accountDeletionSchema>;

export const accountDeletionListResponseSchema = z.object({
  deletions: z.array(accountDeletionSchema),
});
export type AccountDeletionListResponse = z.infer<typeof accountDeletionListResponseSchema>;

/**
 * What deleting an account would do, read before anything is asked for: the
 * workspaces that go completely, the ones where content stays under the
 * placeholder, and the ones that block the deletion.
 */
export const accountDeletionPreviewSchema = z.object({
  userId: idSchema,
  graceDays: z.number().int().positive(),
  /** Deleted with everything in them: the person is their only member. */
  deletedWorkspaces: z.array(
    accountDeletionWorkspaceSchema.extend({
      pageCount: z.number().int().nonnegative(),
      isMemory: z.boolean(),
    }),
  ),
  /** Kept for the other members; the person's pages there show "Gelöschtes Konto". */
  keptWorkspaces: z.array(
    accountDeletionWorkspaceSchema.extend({
      authoredPageCount: z.number().int().nonnegative(),
      memberCount: z.number().int().positive(),
    }),
  ),
  /** The person is the only OWNER here and others are members: transfer first. */
  blockingWorkspaces: z.array(accountDeletionWorkspaceSchema),
  /** The account is the deployment's last active admin and cannot be deleted. */
  lastAdmin: z.boolean(),
  /** Whether the person confirms with a password, or with a sign-in just made. */
  hasPassword: z.boolean(),
  /** A deletion already waiting for this account, if one is. */
  pending: accountDeletionSchema.nullable(),
  /** Whether a deletion can be asked for right now. */
  allowed: z.boolean(),
});
export type AccountDeletionPreview = z.infer<typeof accountDeletionPreviewSchema>;

/**
 * The person's own request. `confirm` is the checkbox in the dialog; the
 * password is required when the account has one, otherwise the session has
 * to be younger than `ACCOUNT_DELETION_FRESH_SESSION_MINUTES`.
 */
export const requestOwnAccountDeletionSchema = z.object({
  confirm: z.literal(true),
  password: z.string().min(1).max(256).optional(),
});
export type RequestOwnAccountDeletion = z.infer<typeof requestOwnAccountDeletionSchema>;

/**
 * An admin's request for another account. `immediate` skips the grace period:
 * for the invitation that went to the wrong address. Asking again for an
 * account whose deletion is blocked or failed schedules it once more.
 */
export const requestAccountDeletionSchema = z.object({
  immediate: z.boolean().default(false),
});
export type RequestAccountDeletion = z.infer<typeof requestAccountDeletionSchema>;
