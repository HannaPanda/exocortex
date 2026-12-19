#!/usr/bin/env node
/**
 * Tells Telegram where this deployment's webhook is, or asks how it is doing
 * (issue #211, ADR-134).
 *
 *   node scripts/telegram-webhook.mjs info     what Telegram knows: address,
 *                                              waiting updates, last error
 *   node scripts/telegram-webhook.mjs set      registers `<APP_URL>/api/channels/
 *                                              telegram/webhook` with the secret,
 *                                              messages and button presses
 *                                              only, and drops
 *                                              updates that waited meanwhile
 *   node scripts/telegram-webhook.mjs delete   stops the webhook
 *
 * Reads `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `APP_URL` and, when a
 * self-hosted Bot API server answers instead of Telegram's,
 * `TELEGRAM_API_BASE_URL` from the environment or the repository's `.env`. Prints neither the token nor the
 * secret, and never a request address, because the Bot API carries the token
 * in its path. Run it after a deploy that changed the address or the secret.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEBHOOK_PATH = '/api/channels/telegram/webhook';

/** `.env` as key and value, quotes removed; the process environment wins. */
function readEnvironment() {
  const values = {};
  try {
    for (const line of readFileSync(join(repoRoot, '.env'), 'utf8').split('\n')) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (match === null) continue;
      values[match[1]] = match[2].replace(/^["']|["']$/g, '');
    }
  } catch {
    // No `.env`: the process environment has to carry everything.
  }
  return { ...values, ...process.env };
}

async function call(token, method, body) {
  let response;
  try {
    response = await fetch(`${apiBase}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    // The error would quote the address, and the address holds the token.
    throw new Error(`${method}: Telegram did not answer`);
  }
  const answer = await response.json().catch(() => ({}));
  if (answer.ok !== true) {
    throw new Error(`${method}: refused with ${answer.error_code ?? response.status}`);
  }
  return answer.result;
}

const command = process.argv[2] ?? 'info';
const env = readEnvironment();
const token = (env.TELEGRAM_BOT_TOKEN ?? '').trim();
const secret = (env.TELEGRAM_WEBHOOK_SECRET ?? '').trim();
const appUrl = (env.APP_URL ?? '').trim().replace(/\/$/, '');
// The same default and the same rule as the worker (`TELEGRAM_API_BASE_URL`).
const apiBase = ((env.TELEGRAM_API_BASE_URL ?? '').trim() || 'https://api.telegram.org').replace(
  /\/+$/,
  '',
);
if (!/^https?:\/\/[^/]/.test(apiBase)) {
  console.error('TELEGRAM_API_BASE_URL is not an http or https address.');
  process.exit(1);
}

if (token.length === 0) {
  console.error('TELEGRAM_BOT_TOKEN is not set; the channel is off.');
  process.exit(1);
}

try {
  if (command === 'set') {
    if (secret.length < 32 || appUrl.length === 0) {
      console.error('TELEGRAM_WEBHOOK_SECRET (32+ characters) and APP_URL are needed.');
      process.exit(1);
    }
    await call(token, 'setWebhook', {
      url: `${appUrl}${WEBHOOK_PATH}`,
      secret_token: secret,
      // Messages, and presses on the approval buttons under a notice (ADR-137).
      allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: true,
      max_connections: 10,
    });
    console.log(`Webhook set: ${appUrl}${WEBHOOK_PATH}`);
  } else if (command === 'delete') {
    await call(token, 'deleteWebhook', { drop_pending_updates: false });
    console.log('Webhook deleted.');
  } else if (command !== 'info') {
    console.error(`Unknown command "${command}": use info, set or delete.`);
    process.exit(1);
  }
  const info = await call(token, 'getWebhookInfo');
  console.log(
    JSON.stringify(
      {
        url: info.url ?? '',
        pendingUpdateCount: info.pending_update_count ?? 0,
        lastErrorDate:
          info.last_error_date === undefined
            ? null
            : new Date(info.last_error_date * 1000).toISOString(),
        lastErrorMessage: info.last_error_message ?? null,
        allowedUpdates: info.allowed_updates ?? null,
        maxConnections: info.max_connections ?? null,
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Telegram call failed');
  process.exit(1);
}
