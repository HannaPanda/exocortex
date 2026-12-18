/**
 * Paths that must never appear in logs. Pino replaces them with `[redacted]`.
 *
 * Document content is deliberately excluded from logs as well; see
 * `docs/security.md`. Only identifiers, sizes and counts may be logged.
 */
export const REDACTED_PATHS: readonly string[] = [
  'password',
  'newPassword',
  'currentPassword',
  'passwordHash',
  'token',
  'accessToken',
  'refreshToken',
  'idToken',
  'sessionToken',
  'ticket',
  'secret',
  'apiKey',
  'authorization',
  'cookie',
  'setCookie',
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'headers.authorization',
  'headers.cookie',
  // Derived and canonical document payloads.
  'yjsState',
  'proseMirrorJson',
  'markdown',
  'plainText',
  'content',
  // Assembled prompts. Since `ai.pageContextEnabled` these can carry a page's
  // full text, and a selection handed over in the editor lands in a message
  // either way, so a prompt logged for debugging would be a document leak into
  // the log files. Nothing logs these today; the entries exist so that adding
  // such a log later cannot quietly become one.
  'prompt',
  'systemPrompt',
  'messages',
  // A mail job's payload (issue #102): the address it goes to and the values
  // the template puts in front of a reader. Nothing logs these -- the mailer
  // and the processor log the template name and the recipient's *domain*, and
  // that is on purpose -- but a job payload is one `logger.error(..., { payload })`
  // away from a log file that holds somebody's post and the address it went to.
  'recipient',
  'mail',
  '*.recipient',
  '*.mail',
  '*.password',
  '*.token',
  '*.secret',
  '*.apiKey',
  '*.yjsState',
  // The Telegram bot token (issue #211, ADR-134), under the name the worker
  // gives it. The value scrubbing below is what catches it inside a string.
  'botToken',
  '*.botToken',
];

/**
 * Credentials that travel inside a URL rather than in a header, recognised
 * by their shape so they are cut out of any string a log line carries: the
 * message, an error's message and stack, the error behind it.
 *
 * The Telegram Bot API puts the bot token in the request path
 * (`/bot<id>:<secret>/sendMessage`, issue #211), so one `fetch` error that
 * quotes its URL, or one careless `${url}`, would write the token into the
 * journal. Path redaction cannot see that: it matches keys, not values.
 */
// No `\b`: in `/bot123:abc` the digits follow letters, so there is no word
// boundary in front of them.
const SECRET_VALUE_PATTERNS: readonly RegExp[] = [/(?<![0-9])\d{5,16}:[A-Za-z0-9_-]{30,}/g];

/** `text` with every value of a known credential shape replaced by the placeholder. */
export function scrubSecretValues(text: string): string {
  let scrubbed = text;
  for (const pattern of SECRET_VALUE_PATTERNS) {
    scrubbed = scrubbed.replace(pattern, '[redacted]');
  }
  return scrubbed;
}

export const REDACTION_PLACEHOLDER = '[redacted]';
