import { createHash, randomBytes } from 'node:crypto';

import { type Prisma } from '@exocortex/database';

import { mcpMemoryResourceIdentifier } from './auth';

/**
 * An OAuth client a person creates for a program that cannot register itself
 * (issue #222, ADR-147). Home Assistant asks for a client id and a secret.
 *
 * The rows are written here and not by the plugin's own endpoint, because that
 * one links every client to the whole MCP resource as well. This client is
 * linked to the memory resource alone, and the plugin refuses to issue a token
 * for a resource a client is not linked to. PKCE stays required.
 */
export interface ProvisionedOAuthClient {
  clientId: string;
  /** Shown once; the row holds only its hash. */
  clientSecret: string;
  data: Prisma.OauthClientCreateInput;
}

/** The plugin's `hashed` storage of a client secret: SHA-256, base64url. */
function hashClientSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('base64url');
}

export function provisionMemoryClient(options: {
  userId: string;
  name: string;
  redirectUrl: string;
  appUrl: string;
}): ProvisionedOAuthClient {
  const clientId = `exo-memory-${randomBytes(12).toString('hex')}`;
  const clientSecret = randomBytes(32).toString('base64url');
  return {
    clientId,
    clientSecret,
    data: {
      clientId,
      clientSecret: hashClientSecret(clientSecret),
      name: options.name,
      user: { connect: { id: options.userId } },
      redirectUris: [options.redirectUrl],
      tokenEndpointAuthMethod: 'client_secret_post',
      applicationType: 'web',
      grantTypes: ['authorization_code', 'refresh_token'],
      responseTypes: ['code'],
      scopes: ['openid', 'profile', 'email', 'offline_access'],
      requirePKCE: true,
      disabled: false,
      resources: {
        create: {
          resource: { connect: { identifier: mcpMemoryResourceIdentifier(options.appUrl) } },
        },
      },
    },
  };
}

/** Whether a client is linked to the memory resource and to nothing else. */
export function isMemoryOnlyClient(
  links: readonly { resourceId: string }[],
  appUrl: string,
): boolean {
  const memory = mcpMemoryResourceIdentifier(appUrl);
  return links.length > 0 && links.every((link) => link.resourceId === memory);
}
