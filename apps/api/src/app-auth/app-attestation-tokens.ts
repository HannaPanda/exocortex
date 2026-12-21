import { type X509Certificate } from 'node:crypto';

import { googleAttestationRoots, normalizeCertificateDigest } from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';

/**
 * The roots an app key's attestation chain has to end at (issue #438,
 * ADR-140). Production: Google's, vendored in `@exocortex/auth`. The
 * integration tests replace this provider with a root they made, which is
 * the only way a root other than Google's ever reaches the verifier: no
 * setting, environment variable or request names one.
 */
export const APP_ATTESTATION_ROOTS = Symbol('APP_ATTESTATION_ROOTS');
export type AppAttestationRoots = readonly X509Certificate[];

export function productionAttestationRoots(): AppAttestationRoots {
  return googleAttestationRoots();
}

/**
 * SHA-256 digests (lowercase hex) of the release app's signing certificate,
 * from `APP_RELEASE_SIGNING_CERT_SHA256`. Empty until a release exists, and
 * then a release key is refused rather than accepted from any signer.
 */
export const APP_RELEASE_SIGNING_DIGESTS = Symbol('APP_RELEASE_SIGNING_DIGESTS');
export type AppReleaseSigningDigests = readonly string[];

export function releaseSigningDigestsOf(env: ApiEnv): AppReleaseSigningDigests {
  const raw = env.APP_RELEASE_SIGNING_CERT_SHA256;
  if (raw === undefined) return [];
  return raw
    .split(',')
    .map((entry) => normalizeCertificateDigest(entry.trim()))
    .filter((entry): entry is string => entry !== null);
}
