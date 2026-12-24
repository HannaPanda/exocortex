import { z } from 'zod';

import { attentionItemSchema, resolveAttentionSchema } from './attention';
import { callApprovalSubjectSchema } from './call-approvals';
import { changesetDecisionResponseSchema, decideChangesetRequestSchema } from './changesets';
import { idSchema, isoDateTimeSchema } from './primitives';

/**
 * Sign-in for the native apps (issue #434, ADR-138): what the consent page in
 * the browser and the device list in the settings send and receive. The token
 * and revocation endpoints the app itself calls speak OAuth 2.0 on the wire
 * (RFC 6749 §5, RFC 7009) and are described in `docs/app-sign-in.md`.
 */

/** The parameters of an authorization request, as the app put them in the address. */
export const appAuthorizationParamsSchema = z.object({
  client_id: z.string().max(200).optional(),
  redirect_uri: z.string().max(2000).optional(),
  response_type: z.string().max(50).optional(),
  code_challenge: z.string().max(200).optional(),
  code_challenge_method: z.string().max(20).optional(),
  state: z.string().max(2000).optional(),
  scope: z.string().max(200).optional(),
  device_name: z.string().max(500).optional(),
});
export type AppAuthorizationParams = z.infer<typeof appAuthorizationParamsSchema>;

/**
 * What the consent page shows before the person decides. `problem` set means
 * the request cannot go on; `denyRedirect` is where "Abbrechen" sends the
 * browser, and is null exactly when the redirect itself is in doubt.
 */
export const appAuthorizationPreviewSchema = z.object({
  clientName: z.string().nullable(),
  deviceName: z.string().nullable(),
  scopes: z.array(z.string()),
  problem: z
    .enum([
      'unknown_client',
      'invalid_redirect_uri',
      'unsupported_response_type',
      'invalid_code_challenge',
      'invalid_scope',
      'invalid_state',
    ])
    .nullable(),
  denyRedirect: z.string().nullable(),
});
export type AppAuthorizationPreview = z.infer<typeof appAuthorizationPreviewSchema>;

/** The person's yes: the same parameters, sent back from the consent page. */
export const appAuthorizeRequestSchema = appAuthorizationParamsSchema;
export type AppAuthorizeRequest = z.infer<typeof appAuthorizeRequestSchema>;

/** Where the browser goes next: the app's redirect, with the code in it. */
export const appAuthorizeResponseSchema = z.object({ redirectTo: z.string() });
export type AppAuthorizeResponse = z.infer<typeof appAuthorizeResponseSchema>;

/**
 * Where a device's key for signed decisions stands (issue #438, ADR-140).
 * The Keystore's word on it, as the attestation proved it.
 */
export const appDeviceKeySecurityLevelSchema = z.enum(['tee', 'strongbox', 'software']);
export type AppDeviceKeySecurityLevel = z.infer<typeof appDeviceKeySecurityLevelSchema>;

export const appDeviceKeySchema = z.object({
  securityLevel: appDeviceKeySecurityLevelSchema,
  /** The app the key belongs to: the release build, or the debug build under the development switch. */
  packageName: z.string(),
  registeredAt: isoDateTimeSchema,
  /** Recorded from the attestation, never required (a person's own system is allowed). */
  deviceLocked: z.boolean().nullable(),
  verifiedBootState: z.enum(['verified', 'self_signed', 'unverified', 'failed']).nullable(),
});
export type AppDeviceKey = z.infer<typeof appDeviceKeySchema>;

/**
 * Deciding approvals in the app, per device (issue #438, ADR-140): off until
 * the person switches it on in the browser. Switching on opens a short
 * window in which the app hands in its key; without a key nothing is
 * decided.
 */
export const appDeviceApprovalsSchema = z.object({
  enabled: z.boolean(),
  /** Until when the app may hand in its key; null when no window is open. */
  enrollmentOpenUntil: isoDateTimeSchema.nullable(),
  key: appDeviceKeySchema.nullable(),
  /** The last decision the app signed on this device; null before the first. */
  lastDecisionAt: isoDateTimeSchema.nullable(),
});
export type AppDeviceApprovals = z.infer<typeof appDeviceApprovalsSchema>;

/** One signed-in app, as the person sees it in their settings. */
export const appDeviceSchema = z.object({
  id: idSchema,
  clientId: z.string(),
  /** The registered client's name, e.g. "eXocortex Android". */
  clientName: z.string(),
  /** What the app called the device when it signed in. */
  name: z.string(),
  scopes: z.array(z.string()),
  createdAt: isoDateTimeSchema,
  /** Last request or refresh, to the minute; null before the first one. */
  lastUsedAt: isoDateTimeSchema.nullable(),
  approvals: appDeviceApprovalsSchema,
});
export type AppDevice = z.infer<typeof appDeviceSchema>;

export const appDeviceListResponseSchema = z.object({ devices: z.array(appDeviceSchema) });
export type AppDeviceListResponse = z.infer<typeof appDeviceListResponseSchema>;

export const revokeAppDeviceResponseSchema = z.object({ revoked: z.literal(true) });
export type RevokeAppDeviceResponse = z.infer<typeof revokeAppDeviceResponseSchema>;

/**
 * Switching approvals in the app on or off for one device, in the browser
 * only (issue #438, ADR-140). Switching on asks for the password (an account
 * without one signs in again first); switching off asks for nothing.
 */
export const setAppDeviceApprovalsRequestSchema = z.object({
  enabled: z.boolean(),
  password: z.string().min(1).max(1_000).optional(),
});
export type SetAppDeviceApprovalsRequest = z.infer<typeof setAppDeviceApprovalsRequestSchema>;

export const setAppDeviceApprovalsResponseSchema = z.object({ device: appDeviceSchema });
export type SetAppDeviceApprovalsResponse = z.infer<typeof setAppDeviceApprovalsResponseSchema>;

/** What the app reads about itself: `GET /api/app-device`. */
export const appDeviceStateSchema = z.object({
  deviceId: idSchema,
  approvals: appDeviceApprovalsSchema,
});
export type AppDeviceState = z.infer<typeof appDeviceStateSchema>;

/**
 * The challenge the app's new key has to be generated with
 * (`setAttestationChallenge`): 32 random bytes, base64url without padding.
 */
export const appKeyEnrollmentChallengeSchema = z.object({
  challenge: z.string(),
  expiresAt: isoDateTimeSchema,
});
export type AppKeyEnrollmentChallenge = z.infer<typeof appKeyEnrollmentChallengeSchema>;

/**
 * The key, handed in as the Keystore's attestation chain: every certificate
 * DER, base64 (standard or url-safe), leaf first, root last.
 */
export const registerAppKeyRequestSchema = z.object({
  certificateChain: z
    .array(
      z
        .string()
        .min(16)
        .max(32_000)
        .regex(/^[A-Za-z0-9+/_-]+={0,2}$/u),
    )
    .min(2)
    .max(10),
});
export type RegisterAppKeyRequest = z.infer<typeof registerAppKeyRequestSchema>;

/** What the app wants to decide, before the person confirms it. */
export const appDecisionChallengeRequestSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('attention'),
      attentionItemId: idSchema,
      /**
       * `attentionItem.call.hash` of the refused call the app has shown with
       * every value (ADR-141). An app that does not show calls does not send
       * it, and is sent to the browser.
       */
      callSha256: callApprovalSubjectSchema.shape.hash.optional(),
    })
    .extend(resolveAttentionSchema.shape),
  z
    .object({
      kind: z.literal('changeset'),
      changesetId: idSchema,
      decision: z.enum(['apply', 'reject']),
    })
    .extend(decideChangesetRequestSchema.shape),
]);
export type AppDecisionChallengeRequest = z.infer<typeof appDecisionChallengeRequestSchema>;

/**
 * The challenge to sign, and what it binds, so the app can show the person
 * exactly that before the fingerprint prompt. `challenge` is the canonical
 * text (`docs/app-sign-in.md`); the app signs its UTF-8 bytes as they are.
 */
export const appDecisionChallengeResponseSchema = z.object({
  challenge: z.string(),
  expiresAt: isoDateTimeSchema,
  subject: z.object({ kind: z.enum(['attention', 'changeset']), id: idSchema }),
  decision: z.enum(['answer', 'apply', 'reject']),
  optionId: z.string().nullable(),
  changeIds: z.array(idSchema),
  pages: z.array(z.object({ documentId: idSchema, revision: isoDateTimeSchema.nullable() })),
});
export type AppDecisionChallengeResponse = z.infer<typeof appDecisionChallengeResponseSchema>;

/** The signed challenge: the text as it came, and the signature, base64. */
export const appDecisionRequestSchema = z.object({
  challenge: z.string().min(1).max(8_000),
  signature: z
    .string()
    .min(16)
    .max(400)
    .regex(/^[A-Za-z0-9+/_-]+={0,2}$/u),
});
export type AppDecisionRequest = z.infer<typeof appDecisionRequestSchema>;

/** What the decision did, the answer of the route it went through. */
export const appDecisionResponseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('attention'), attentionItem: attentionItemSchema }),
  z.object({ kind: z.literal('changeset') }).extend(changesetDecisionResponseSchema.shape),
]);
export type AppDecisionResponse = z.infer<typeof appDecisionResponseSchema>;
