/**
 * Key names that are secret material by what they are called (issue #220).
 *
 * Shared by the HTTP response audit and the realtime event audit, so a name
 * added here is refused on both surfaces. Both spellings are listed where
 * a library answers in snake case (Better Auth's OAuth routes, a JWK).
 */
export const SECRET_KEY =
  /^(password|passwordHash|token_?Hash|secret_?Hash|.*Ciphertext|.*AuthTag|tokenIv|secretIv|encrypted.*|private_?Key|client_?Secret|access_?Token|refresh_?Token|id_?Token)$/i;

/** The paths of every key under `value` whose name is secret material. */
export function secretKeys(value: unknown, at = '$'): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => secretKeys(item, `${at}[${index}]`));
  }
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => [
    ...(SECRET_KEY.test(key) ? [`${at}.${key}`] : []),
    ...secretKeys(child, `${at}.${key}`),
  ]);
}
