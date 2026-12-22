import { z } from 'zod';

/** Trimmed, non-empty string. Rejects accidental empty environment values. */
const requiredString = z.string().trim().min(1);

const booleanFromString = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((value) => value === true || value === 'true' || value === '1');

const port = z.coerce.number().int().min(1).max(65535);

export const nodeEnvSchema = z.enum(['development', 'test', 'production']);
export type NodeEnvironment = z.infer<typeof nodeEnvSchema>;

export const baseSchema = z.object({
  NODE_ENV: nodeEnvSchema.default('development'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).default('info'),
  /** Browser-visible origin of the web application. */
  APP_URL: z.url(),
});

export const databaseSchema = z.object({
  DATABASE_URL: requiredString.refine((value) => value.startsWith('postgres'), {
    message: 'DATABASE_URL must be a PostgreSQL connection string',
  }),
});

export const redisSchema = z.object({
  REDIS_URL: requiredString.refine((value) => value.startsWith('redis'), {
    message: 'REDIS_URL must be a redis:// or rediss:// connection string',
  }),
});

export const authSchema = z.object({
  BETTER_AUTH_SECRET: requiredString.min(32, {
    message: 'BETTER_AUTH_SECRET must be at least 32 characters (openssl rand -hex 32)',
  }),
  BETTER_AUTH_URL: z.url(),
});

export const collaborationTicketSchema = z.object({
  COLLABORATION_TICKET_SECRET: requiredString.min(32, {
    message: 'COLLABORATION_TICKET_SECRET must be at least 32 characters (openssl rand -hex 32)',
  }),
  COLLABORATION_TICKET_TTL_SECONDS: z.coerce.number().int().min(10).max(600).default(60),
});

export const storageSchema = z.object({
  S3_ENDPOINT: z.url(),
  S3_REGION: requiredString.default('us-east-1'),
  S3_BUCKET: requiredString,
  S3_ACCESS_KEY_ID: requiredString,
  S3_SECRET_ACCESS_KEY: requiredString,
  S3_FORCE_PATH_STYLE: booleanFromString.default(true),
});

export const mailSchema = z.object({
  SMTP_HOST: requiredString,
  SMTP_PORT: port,
  SMTP_FROM: requiredString,
  /**
   * Credentials for the relay. Optional as a pair: Mailpit accepts anything and
   * needs none, a public relay needs both. Supplying them also switches the
   * transport to STARTTLS, because a password must never cross the wire in the
   * clear -- see `createMailer`.
   */
  SMTP_USER: z.string().trim().min(1).optional(),
  SMTP_PASSWORD: z.string().trim().min(1).optional(),
});

export const aiSchema = z.object({
  AI_PROVIDER: z.enum(['mock', 'openrouter']).default('mock'),
  OPENROUTER_API_KEY: z.string().trim().optional(),
  OPENROUTER_BASE_URL: z.url().default('https://openrouter.ai/api/v1'),
  /** Main driver model. Falls back to the provider's own default when unset. */
  OPENROUTER_DEFAULT_MODEL: z.string().trim().optional(),
  /**
   * Cheap vision-capable model used only to describe document images as text
   * before the main model (which may not support vision, e.g. GLM) sees them.
   * Vision preprocessing is skipped entirely when unset.
   */
  OPENROUTER_VISION_MODEL: z.string().trim().optional(),
  /**
   * Key for the Cline preset (issue #187). Only a model registered with
   * `provider: cline` uses it, and such a model fails closed while it is
   * unset. The address it is sent to is fixed in `provider-presets.ts`.
   */
  CLINE_API_KEY: z.string().trim().optional(),
  /**
   * Base URL of a docling-serve instance, e.g. `http://127.0.0.1:5010`. Unset
   * means the Docling extractor is never built, so `ai.pdfExtractor: 'docling'`
   * degrades to "not configured" instead of failing at request time.
   */
  DOCLING_BASE_URL: z.url().optional(),
  /**
   * Base URL of an Ollama server for embeddings, e.g. `http://127.0.0.1:11434`
   * (issue #153, ADR-146). Unset means a `local/…` embedding model has nobody
   * to answer it, and the search stays with full text.
   */
  EMBEDDING_LOCAL_BASE_URL: z.url().optional(),
  /**
   * Base URL of a Steel browser, e.g. `http://127.0.0.1:3000`. Unset means web
   * research has no way to fetch a page, so `POST /api/research/fetch` answers
   * "not configured" instead of failing somewhere deeper (issue #26).
   *
   * Infrastructure, not configuration: which containers this host runs is a
   * fact about the machine, which is why it is here and not in the `setting`
   * table (ADR-013). What a workspace gets to decide is `ai.webResearch*`.
   */
  STEEL_BASE_URL: z.url().optional(),
  /** Sent as `steel-api-key`. A self-hosted Steel asks for none, so this stays unset here. */
  STEEL_API_KEY: z.string().trim().optional(),
  /**
   * Base URL of the stealth fetch service (`deploy/stealth-fetch`, issue
   * #407), e.g. `http://127.0.0.1:8092`. Unset means there is no second
   * browser: `mode: "stealth"` answers "not configured" and `auto` keeps
   * Steel's answer. Whether a workspace may use it is
   * `ai.webStealthFetchEnabled`, which defaults to off on top of this.
   */
  STEALTH_FETCH_BASE_URL: z.url().optional(),
  /**
   * Base URL of a SearXNG instance, e.g. `http://127.0.0.1:8090`. Unset means
   * `exo_web_search` does not exist at all, which is the honest state: without
   * a search source a run needs an address it already knows, and that is
   * looking something up rather than researching.
   */
  SEARXNG_BASE_URL: z.url().optional(),
});

/**
 * CalDAV credentials for the calendar sync. Optional throughout: an unset
 * account means "no calendar configured", which degrades the sync job to a
 * no-op instead of stopping the worker from booting.
 *
 * These live in the environment rather than the `setting` table because the
 * table is not encrypted (ADR-013 makes it the authority for *configuration*,
 * not for credentials). Source of truth is Infisical, project `Exocortex`,
 * env `prod`; `deploy/infisical-sync-env.py` merges them into the root `.env`.
 *
 * Known limit: one account per provider. A second mailbox.org account has to
 * move to a per-account row that references its own Infisical key.
 */
export const calendarSchema = z.object({
  /** CalDAV entry point, e.g. `https://dav.mailbox.org/`. Discovery starts here. */
  MAILBOX_CALDAV_URL: z.url().optional(),
  MAILBOX_CALDAV_USERNAME: z.string().trim().min(1).optional(),
  MAILBOX_CALDAV_PASSWORD: z.string().min(1).optional(),
});

export const apiProcessSchema = z.object({
  API_PORT: port.default(3211),
  MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .max(512 * 1024 * 1024)
    .default(26_214_400),
});

/**
 * Shared secret the worker uses to mint short-lived service tokens the API
 * accepts as bearer credentials. Optional on purpose: when unset the built-in
 * AI simply runs without tools, so a missing line in `.env` can never stop a
 * process from booting.
 */
export const serviceTokenSchema = z.object({
  SERVICE_TOKEN_SECRET: z.string().trim().min(32).optional(),
  SERVICE_TOKEN_TTL_SECONDS: z.coerce.number().int().min(30).max(3_600).default(300),
});

/**
 * Key that encrypts the stored third-party credentials, among them the provider
 * keys in `ai_provider_connection` (issue #52, ADR-023, ADR-129): 32 bytes,
 * base64, e.g. `openssl rand -base64 32`.
 *
 * Optional like `SERVICE_TOKEN_SECRET`, and for the same reason: an unset line
 * in `.env` must never stop a process from booting. Unset means a workspace
 * cannot bring its own provider key, and every AI run is paid for with the
 * deployment's key, which is exactly how the deployment behaved before BYOK.
 */
export const credentialEncryptionSchema = z.object({
  CREDENTIAL_ENCRYPTION_KEY: z.string().trim().optional(),
});

/**
 * The application server's VAPID key pair for Web Push (issue #30, ADR-048).
 *
 * A credential, so it lives here and never in the `setting` table (ADR-023).
 * Optional for the same reason as the two above: an unset line in `.env` must
 * never stop a process from booting, and unset simply means this deployment
 * sends no push notifications. `node scripts/generate-vapid-keys.mjs` prints a
 * pair.
 *
 * The API needs the public half as well: it is what a browser subscribes
 * with, and it is public by definition -- the private half is the worker's
 * alone, because the worker is the only process that sends.
 */
export const pushSchema = z.object({
  VAPID_PUBLIC_KEY: z.string().trim().optional(),
  VAPID_PRIVATE_KEY: z.string().trim().optional(),
  /** Contact for the push services, `mailto:` or `https:` (RFC 8292). */
  VAPID_SUBJECT: z.string().trim().optional(),
});

/** An optional line that may be present but empty in `.env`: empty means unset. */
const optionalSecret = z.preprocess(
  (value) => (typeof value === 'string' && value.trim().length === 0 ? undefined : value),
  z.string().trim().optional(),
);

/**
 * The Telegram channel's half the API needs (issue #211, ADR-134): the secret
 * Telegram sends with every webhook call, and the bot's user name for the
 * pairing link. Never the bot token: the process answering the public
 * internet only has to recognise Telegram, not speak as the bot. Unset or
 * empty means the channel is off and the webhook answers 404.
 */
export const telegramWebhookSchema = z.object({
  TELEGRAM_WEBHOOK_SECRET: z.preprocess(
    (value) => (typeof value === 'string' && value.trim().length === 0 ? undefined : value),
    z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{32,256}$/, {
        message: 'TELEGRAM_WEBHOOK_SECRET must be 32-256 characters of A-Z, a-z, 0-9, _ and -',
      })
      .optional(),
  ),
  /** The bot's user name without `@`; only used to build the `t.me` pairing link. */
  TELEGRAM_BOT_USERNAME: optionalSecret,
});

/**
 * The bot token (issue #211, ADR-134), the worker's alone: it is the only
 * process that sends. The Bot API carries the token in its path, so nothing
 * builds a log line from a request URL. Unset or empty means nothing is sent
 * and every delivery ends as `channel_unconfigured`.
 */
export const telegramBotSchema = z.object({
  TELEGRAM_BOT_TOKEN: optionalSecret,
  /**
   * Where the Bot API answers: Telegram's own server unless a deployment runs
   * the self-hosted Bot API server (`telegram-bot-api`) or, in the security
   * lab, a recording stand-in on its own internal network. The token goes to
   * this address, so it comes from the environment and from nowhere else.
   */
  TELEGRAM_API_BASE_URL: z.preprocess(
    (value) => (typeof value === 'string' && value.trim().length === 0 ? undefined : value),
    z
      .url({ protocol: /^https?$/ })
      .transform((value) => value.replace(/\/+$/, ''))
      .default('https://api.telegram.org'),
  ),
  /**
   * How long a button under a notice about an approval answers (ADR-137), in
   * seconds: a day unless set, never longer. Only the security lab shortens
   * it, so that it can show an expired button being refused.
   */
  TELEGRAM_APPROVAL_BUTTON_TTL_SECONDS: z.preprocess(
    (value) => (typeof value === 'string' && value.trim().length === 0 ? undefined : value),
    z.coerce.number().int().min(30).max(86_400).default(86_400),
  ),
});

export const sandboxSchema = z.object({
  /**
   * The container broker's socket (issue #183). The worker asks it for every
   * LaTeX build instead of reaching Docker, whose socket its unit hides.
   */
  EXOCORTEX_SANDBOX_SOCKET: z.string().trim().min(1).default('/run/exocortex-sandbox/broker.sock'),
});

export const internalApiSchema = z.object({
  /** Internal base URL of the REST API, used by the worker's tool loop. */
  API_URL: z.url().default('http://127.0.0.1:3211'),
});

export const collaborationProcessSchema = z.object({
  COLLABORATION_PORT: port.default(3212),
});

/**
 * Internal base URL of the collaboration server, used by the API to push a
 * non-editor write into an open editing session (ADR-016). Loopback by default
 * because the endpoint behind it is private: it must never be published through
 * the reverse proxy.
 */
export const internalCollaborationSchema = z.object({
  COLLABORATION_INTERNAL_URL: z.url().default('http://127.0.0.1:3212'),
});

/**
 * Distributed tracing (issue #57). Off unless an endpoint is configured, and
 * the switch is here rather than in the `setting` table on purpose: the tracer
 * has to exist before the first request is served, which is well before the
 * database is read (ADR-013 leaves bootstrap to the environment).
 */
export const tracingSchema = z.object({
  /** OTLP/HTTP base URL of the collector, e.g. `http://127.0.0.1:4318`. Empty means no tracing. */
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().trim().optional(),
  /** `key=value,key2=value2` for a collector that wants an authorization header. */
  OTEL_EXPORTER_OTLP_HEADERS: z.string().trim().optional(),
  /** Fraction of traces to keep, 0 to 1. A child always follows its parent's decision. */
  OTEL_TRACES_SAMPLER_RATIO: z.coerce.number().min(0).max(1).default(1),
  /** Switches tracing off without removing the endpoint. */
  OTEL_TRACES_ENABLED: booleanFromString.default(true),
});

export const webProcessSchema = z.object({
  WEB_PORT: port.default(3210),
});

/**
 * Values that are safe to ship to the browser bundle. Everything referenced
 * here is public by definition; secrets must never be added.
 */
export const publicSchema = z.object({
  PUBLIC_API_URL: z.url(),
  PUBLIC_COLLABORATION_URL: requiredString.refine(
    (value) => value.startsWith('ws://') || value.startsWith('wss://'),
    { message: 'PUBLIC_COLLABORATION_URL must be a ws:// or wss:// URL' },
  ),
});

/**
 * The release build of the Android app, as its signing certificate's SHA-256
 * (issue #438, ADR-140): a key for signed decisions is accepted only from an
 * app the Keystore says was signed with one of these. Comma-separated, hex,
 * colons allowed (`AB:CD:…`), so a rotated certificate can sit beside the
 * old one for a while.
 *
 * In the environment and not in the `setting` table (ADR-013): it is the
 * trust anchor of the decision the setting table cannot be trusted to hold,
 * since an admin token writes settings, and whoever may change it decides
 * which software may hold the keys. It is public, not a secret. Unset means
 * the release app has no fingerprint yet (no release exists), and switching
 * approvals on for it is refused with `app_attestation_fingerprint_missing`;
 * nothing is assumed.
 */
export const appAttestationSchema = z.object({
  APP_RELEASE_SIGNING_CERT_SHA256: z.preprocess(
    (value) => (typeof value === 'string' && value.trim().length === 0 ? undefined : value),
    z
      .string()
      .trim()
      .regex(/^(?:[0-9A-Fa-f:]{64,95})(?:\s*,\s*[0-9A-Fa-f:]{64,95})*$/u, {
        message:
          'APP_RELEASE_SIGNING_CERT_SHA256 must be one or more SHA-256 digests in hex, comma-separated',
      })
      .optional(),
  ),
});

export const apiEnvSchema = baseSchema
  .extend(databaseSchema.shape)
  .extend(redisSchema.shape)
  .extend(authSchema.shape)
  .extend(collaborationTicketSchema.shape)
  .extend(storageSchema.shape)
  .extend(mailSchema.shape)
  .extend(aiSchema.shape)
  .extend(apiProcessSchema.shape)
  .extend(publicSchema.shape)
  .extend(serviceTokenSchema.shape)
  .extend(credentialEncryptionSchema.shape)
  .extend(pushSchema.shape)
  .extend(telegramWebhookSchema.shape)
  .extend(appAttestationSchema.shape)
  .extend(internalCollaborationSchema.shape)
  .extend(tracingSchema.shape);

export const workerEnvSchema = baseSchema
  .extend(databaseSchema.shape)
  .extend(redisSchema.shape)
  .extend(storageSchema.shape)
  // The worker sends the mails nobody is waiting on (issue #102). Same keys as
  // the API reads, because there is one relay and one `.env`: a second set of
  // variables would be a second relay one process could be pointed at without
  // the other noticing.
  .extend(mailSchema.shape)
  .extend(aiSchema.shape)
  .extend(calendarSchema.shape)
  .extend(serviceTokenSchema.shape)
  .extend(credentialEncryptionSchema.shape)
  .extend(pushSchema.shape)
  .extend(telegramBotSchema.shape)
  .extend(sandboxSchema.shape)
  .extend(internalApiSchema.shape)
  .extend(tracingSchema.shape);

export const collaborationEnvSchema = baseSchema
  .extend(databaseSchema.shape)
  .extend(redisSchema.shape)
  .extend(collaborationTicketSchema.shape)
  .extend(collaborationProcessSchema.shape)
  .extend(tracingSchema.shape);

export const webEnvSchema = baseSchema.extend(webProcessSchema.shape).extend(publicSchema.shape);

export type ApiEnv = z.infer<typeof apiEnvSchema>;
export type WorkerEnv = z.infer<typeof workerEnvSchema>;
export type CollaborationEnv = z.infer<typeof collaborationEnvSchema>;
export type WebEnv = z.infer<typeof webEnvSchema>;
export type PublicEnv = z.infer<typeof publicSchema>;
