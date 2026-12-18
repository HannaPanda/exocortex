#!/usr/bin/env node
/**
 * The lab's cast as SQL, for `psql` inside the lab's Postgres (issue #181).
 *
 *   node security-lab/seed/db-seed.mjs security-lab/.env.lab | psql …
 *
 * Accounts, workspaces and memberships are the one part of the seed that has
 * no HTTP route: self-registration is off and a membership comes from an
 * invitation mail. So they are written the way `pnpm db:provision-user`
 * writes them (same tables, same scrypt format), and everything else is made
 * over HTTP by the suite's global setup, as the person it belongs to.
 *
 * Idempotent and restoring: run before every `security-lab:test`, it puts back
 * what the previous run's revocation cases took away (a removed membership, a
 * disabled account), so every run starts from the same state.
 */
import { randomBytes, scryptSync } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { LAB_USERS, LAB_WORKSPACES } from '../src/lab-constants.mjs';

const envFile = process.argv[2];
if (envFile === undefined) {
  console.error('Usage: node security-lab/seed/db-seed.mjs <.env.lab>');
  process.exit(2);
}

/** `KEY=value` lines, as generate-env.mjs writes them. */
function readEnv(path) {
  const values = new Map();
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match !== null) values.set(match[1], match[2]);
  }
  return values;
}

/** Better Auth's scrypt format, as `packages/database/scripts/provision-user.ts` writes it. */
function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const key = scryptSync(password.normalize('NFKC'), salt, 64, {
    N: 16_384,
    r: 16,
    p: 1,
    maxmem: 128 * 16_384 * 16 * 2,
  });
  return `${salt}:${key.toString('hex')}`;
}

/** A SQL string literal. Every value here is ours, but quoting costs nothing. */
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;

const env = readEnv(envFile);
const statements = ['BEGIN;'];

for (const user of LAB_USERS) {
  const password = env.get(user.passwordVariable);
  if (password === undefined || password.length < 12) {
    console.error(`${user.passwordVariable} is missing from ${envFile}`);
    process.exit(1);
  }
  statements.push(
    `INSERT INTO "user" (id, name, email, "emailVerified", role, "createdAt", "updatedAt")
     VALUES (${literal(user.id)}, ${literal(user.name)}, ${literal(user.email)}, true, ${literal(user.role)}, now(), now())
     ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, "disabledAt" = NULL, "updatedAt" = now();`,
    `INSERT INTO account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
     VALUES (${literal(`${user.id}0credential`)}, ${literal(user.id)}, 'credential', ${literal(user.id)}, ${literal(hashPassword(password))}, now(), now())
     ON CONFLICT (id) DO UPDATE SET password = EXCLUDED.password, "updatedAt" = now();`,
  );
}

for (const workspace of LAB_WORKSPACES) {
  statements.push(
    `INSERT INTO workspace (id, name, slug, "createdAt", "updatedAt")
     VALUES (${literal(workspace.id)}, ${literal(workspace.name)}, ${literal(workspace.slug)}, now(), now())
     ON CONFLICT (id) DO UPDATE SET "archivedAt" = NULL, "updatedAt" = now();`,
  );
  const memberIds = [];
  for (const [userKey, role] of Object.entries(workspace.members)) {
    const user = LAB_USERS.find((candidate) => candidate.key === userKey);
    if (user === undefined) throw new Error(`Unknown lab user ${userKey}`);
    memberIds.push(user.id);
    statements.push(
      `INSERT INTO workspace_member (id, "workspaceId", "userId", role, "createdAt", "updatedAt")
       VALUES (${literal(`${workspace.id}0${user.id}`)}, ${literal(workspace.id)}, ${literal(user.id)}, ${literal(role)}, now(), now())
       ON CONFLICT ("workspaceId", "userId") DO UPDATE SET role = EXCLUDED.role, "updatedAt" = now();`,
    );
  }
  // Nobody else: a membership a test created does not survive into the next run.
  statements.push(
    `DELETE FROM workspace_member WHERE "workspaceId" = ${literal(workspace.id)}
       AND "userId" NOT IN (${memberIds.map(literal).join(', ')});`,
  );
}

// The tokens of the previous run go: each run makes five active ones for
// ownerA, and an account may hold twenty, so a fifth run on the same lab would
// otherwise be refused before its first case.
// The same for the personal data exports, which allow five a day, and for
// the Telegram links of the cast (issue #211): a person may make ten pairing
// codes an hour, counted from `channel_event`, and the telegram cases make
// three for memberA on every run.
const castIds = LAB_USERS.map((user) => literal(user.id)).join(', ');
statements.push(
  `DELETE FROM api_token WHERE "userId" IN (${castIds});`,
  `DELETE FROM account_export WHERE "userId" IN (${castIds});`,
  `DELETE FROM channel_binding WHERE "userId" IN (${castIds});`,
  `DELETE FROM channel_pairing_code WHERE "userId" IN (${castIds});`,
  `DELETE FROM channel_event WHERE "userId" IN (${castIds});`,
);

statements.push('COMMIT;');
process.stdout.write(`${statements.join('\n')}\n`);
