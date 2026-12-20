import { z } from 'zod';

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
});
export type AppDevice = z.infer<typeof appDeviceSchema>;

export const appDeviceListResponseSchema = z.object({ devices: z.array(appDeviceSchema) });
export type AppDeviceListResponse = z.infer<typeof appDeviceListResponseSchema>;

export const revokeAppDeviceResponseSchema = z.object({ revoked: z.literal(true) });
export type RevokeAppDeviceResponse = z.infer<typeof revokeAppDeviceResponseSchema>;
