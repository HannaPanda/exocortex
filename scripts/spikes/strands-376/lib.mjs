// Shared plumbing for the #376 spike harness. Reads the repository .env into
// process.env without ever printing a value.
import fs from 'node:fs';

export const REPO = process.env.EXOCORTEX_REPO ?? '/var/www/exocortex';
// The e2e accounts' workspace ("Exocortex Team"), never a person's own.
export const WORKSPACE_ID = process.env.S376_WORKSPACE;
if (!WORKSPACE_ID) throw new Error('Set S376_WORKSPACE to the id of the e2e workspace.');
export const OUT = process.env.S376_OUT ?? new URL('./results/', import.meta.url).pathname;
fs.mkdirSync(OUT, { recursive: true });

for (const line of fs.readFileSync(`${REPO}/.env`, 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
}

export const API = process.env.API_URL;

/** Signs the e2e owner in and returns a cookie header. */
export async function signIn() {
  const res = await fetch(`${API}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: process.env.PUBLIC_APP_URL ?? 'https://exocortex.app',
    },
    body: JSON.stringify({
      email: 'johanna@exocortex.app',
      password: process.env.SEED_JOHANNA_PASSWORD,
    }),
  });
  if (!res.ok) throw new Error(`sign-in failed: ${res.status}`);
  const cookies = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  const body = await res.json();
  return { cookie: cookies.join('; '), userId: body.user?.id };
}

export async function api(session, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      cookie: session.cookie,
      origin: process.env.PUBLIC_APP_URL ?? 'https://exocortex.app',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  const json = text.length > 0 ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  return json;
}

export function db() {
  return (process.env.DATABASE_URL ?? '').split('?')[0];
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
