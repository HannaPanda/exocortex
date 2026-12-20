import { z } from 'zod';

import { idSchema, isoDateTimeSchema } from './primitives';

/**
 * Immediate withdrawal of authorization (issue #62).
 *
 * HTTP authorization is decided per request, so a revoked member is refused the
 * moment the next call arrives. A WebSocket is decided once, at the handshake,
 * and then lives for hours: without this channel a member who was removed from
 * a workspace kept receiving its events, and a connection that was writable when
 * it opened stayed writable after the role behind it was taken away.
 *
 * The messages travel on their own Redis channel rather than on the application
 * event bus, for two reasons: the event bus fans out into browser rooms, which
 * is precisely where a revocation must not be published, and every process that
 * holds long-lived connections has to see them, not only the API.
 */
export const AUTHORIZATION_REVOCATION_CHANNEL = 'exocortex:revocations';

export const AUTHORIZATION_REVOCATION_REASONS = [
  /** The membership row is gone. */
  'workspace_membership_removed',
  /**
   * The role changed. Sent for a promotion as well as for a demotion: a widened
   * permission must not seep into a connection that was authorized under the
   * old one either, it takes effect when the client authenticates again.
   */
  'workspace_role_changed',
  /** The account was switched off; every workspace is affected. */
  'account_disabled',
  /** The account was deleted outright; every workspace is affected. */
  'account_deleted',
  /**
   * A page share was withdrawn or narrowed (issue #83). Sent for a widening
   * too, for the reason `workspace_role_changed` gives: a connection
   * authorized under the old grant is replaced rather than patched, so the
   * new right arrives through a fresh handshake or not at all.
   */
  'document_share_changed',
  /**
   * One signed-in app was revoked (issue #434, ADR-138): by the person, by
   * its own sign-out, or because one of its refresh tokens was used twice.
   * Carries `credentialId`, and reaches only connections opened with that
   * credential; the person's other connections are none of its business.
   */
  'app_device_revoked',
  /**
   * One `exo_` API token was revoked (issue #435). Carries `credentialId`
   * (`token:<tokenId>`) and, like `app_device_revoked`, reaches only the
   * connections opened with that token.
   */
  'api_token_revoked',
  /**
   * One browser session ended: signed out, revoked or expired (issue #435).
   * Carries `credentialId` (`session:<sessionId>`) and reaches only the
   * connections opened with that session. The browser's own socket carries
   * no credential id, so it is not one of them.
   */
  'session_ended',
] as const;

export const authorizationRevocationReasonSchema = z.enum(AUTHORIZATION_REVOCATION_REASONS);
export type AuthorizationRevocationReason = z.infer<typeof authorizationRevocationReasonSchema>;

export const authorizationRevocationSchema = z.object({
  userId: idSchema,
  /** `null` means every workspace: the account itself lost its access. */
  workspaceId: idSchema.nullable(),
  reason: authorizationRevocationReasonSchema,
  /**
   * Set when one credential lost its access rather than the account or a
   * membership (issue #434): `app:<deviceId>` for a signed-in app,
   * `token:<tokenId>` for an `exo_` token, `session:<sessionId>` for a
   * browser session (issue #435). A process ends only the connections it
   * opened with exactly this credential.
   */
  credentialId: z.string().min(1).max(200).optional(),
  emittedAt: isoDateTimeSchema,
  correlationId: z.string(),
});
export type AuthorizationRevocation = z.infer<typeof authorizationRevocationSchema>;

/**
 * Server -> browser notice that one workspace subscription was dropped.
 *
 * Kept off `REALTIME_EVENT_NAME`: that name carries workspace-scoped domain
 * events to everybody in a room, while this one is addressed to a single socket
 * and says nothing about the workspace's content. The browser answers it by
 * subscribing again, which re-runs the membership check -- so a role change ends
 * with the client holding whatever the new role allows, and a removal ends with
 * a refusal it can show.
 */
export const REALTIME_REVOCATION_EVENT_NAME = 'exocortex.subscription.revoked';

export const subscriptionRevokedSchema = z.object({
  workspaceId: idSchema,
  reason: authorizationRevocationReasonSchema,
});
export type SubscriptionRevoked = z.infer<typeof subscriptionRevokedSchema>;

/**
 * Server -> browser notice that a page grant held by this account changed
 * (issue #232): given, narrowed, widened or withdrawn.
 *
 * Sent to every socket of the grantee, subscribed to the page's workspace or
 * not. A grantee is not a member, so it never is: without this notice the list
 * "Mit mir geteilt" in the navigation would go on naming a page that is gone
 * until the next reload. It carries the workspace id and nothing else, which
 * the grantee already has from that list; the browser answers by reading the
 * list again, and the server decides from the grants as they are then.
 */
export const REALTIME_GRANTS_CHANGED_EVENT_NAME = 'exocortex.grants.changed';

export const grantsChangedSchema = z.object({ workspaceId: idSchema });
export type GrantsChanged = z.infer<typeof grantsChangedSchema>;
