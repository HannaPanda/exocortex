#!/usr/bin/env node
/**
 * Hands one alert of this host to the deployment's own Telegram bot (issue
 * #211, ADR-135), for scripts that run outside the four units:
 * `deploy/ci-status.sh --alert` today, `deploy/backup-alert.sh` when it moves.
 *
 *   node packages/database/scripts/host-alert.mjs \
 *     --source ci_red|ci_green|backup_failed --subject "<one line>" \
 *     [--url https://...] [--wait <seconds>]          detail lines on stdin
 *
 * It writes a `host_alert` row; the worker's minute sweep `notify-operations`
 * claims it and queues one message per admin whose linked chat wants
 * `HOST_ALERT` (on by default). The script waits for that and says how it
 * went, so the caller can fall back to its old sender without ever sending
 * twice:
 *
 *   exit 0  the worker took it and at least one message is out or on its way
 *   exit 3  nobody would receive it, or the worker did not take it in time and
 *           the script claimed it for the fallback; the worker will not send it
 *   exit 4  the worker took it, but every message was dropped or refused
 *   exit 1  the database could not be reached or the arguments are wrong
 *
 * Reads `DATABASE_URL` from the repository's `.env` inside this process, so
 * no address, password or token ever stands on a command line or in its
 * output. Prints ids, counts and states, nothing else.
 */
import { setTimeout as sleep } from 'node:timers/promises';

import { createPrismaClient, telegramNoticeRecipients } from '../dist/index.js';

const SOURCES = new Set(['ci_red', 'ci_green', 'backup_failed']);
const LIMITS = { subject: 300, detail: 2000, url: 500 };

function parseArguments(argv) {
  const result = { source: null, subject: null, url: null, waitSeconds: 100 };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const value = argv[index + 1];
    if (argument === '--source') result.source = value ?? null;
    else if (argument === '--subject') result.subject = value ?? null;
    else if (argument === '--url') result.url = value ?? null;
    else if (argument === '--wait') result.waitSeconds = Number(value);
    else throw new Error(`Unknown argument: ${argument}`);
    index += 1;
  }
  if (result.source === null || !SOURCES.has(result.source)) {
    throw new Error('--source must be ci_red, ci_green or backup_failed');
  }
  if (result.subject === null || result.subject.trim().length === 0) {
    throw new Error('--subject is required');
  }
  if (result.url !== null && !/^https:\/\/[^\s]+$/.test(result.url)) result.url = null;
  if (!Number.isFinite(result.waitSeconds) || result.waitSeconds < 0) result.waitSeconds = 100;
  return result;
}

async function readStdin() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function cut(text, max) {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`;
}

async function main() {
  let options;
  try {
    options = parseArguments(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  const detail = cut(await readStdin(), LIMITS.detail);

  const prisma = createPrismaClient();
  try {
    const admins = await prisma.user.findMany({
      where: { role: 'ADMIN', disabledAt: null },
      select: { id: true },
    });
    const recipients = await telegramNoticeRecipients(
      prisma,
      admins.map((admin) => admin.id),
      'HOST_ALERT',
    );
    if (recipients.length === 0) {
      console.log('host-alert: no admin has a linked chat that wants it; use the fallback.');
      return 3;
    }

    const alert = await prisma.hostAlert.create({
      data: {
        source: options.source,
        subject: cut(options.subject, LIMITS.subject),
        detail: detail.length > 0 ? detail : null,
        url: options.url === null ? null : cut(options.url, LIMITS.url),
      },
      select: { id: true },
    });
    console.log(`host-alert: ${alert.id} written for ${recipients.length} chat(s).`);

    const deadline = Date.now() + options.waitSeconds * 1000;
    while (Date.now() < deadline) {
      await sleep(5000);
      const row = await prisma.hostAlert.findUnique({
        where: { id: alert.id },
        select: { claimedBy: true },
      });
      if (row?.claimedBy === 'worker') break;
    }

    let row = await prisma.hostAlert.findUnique({
      where: { id: alert.id },
      select: { claimedBy: true, queued: true },
    });
    if (row?.claimedBy !== 'worker') {
      // Claimed on the value read: either the fallback takes it now, or the
      // worker took it a moment ago and this script waits for its messages.
      const claimed = await prisma.hostAlert.updateMany({
        where: { id: alert.id, claimedAt: null },
        data: { claimedAt: new Date(), claimedBy: 'fallback' },
      });
      if (claimed.count === 1) {
        console.log(`host-alert: ${alert.id} not taken in time; claimed for the fallback.`);
        return 3;
      }
      row = await prisma.hostAlert.findUnique({
        where: { id: alert.id },
        select: { claimedBy: true, queued: true },
      });
    }

    // The worker has it. Wait a little for the messages themselves.
    const keyPrefix = `notice-host-${alert.id}-`;
    const until = Date.now() + 30_000;
    let states = [];
    while (Date.now() < until) {
      const deliveries = await prisma.channelDelivery.findMany({
        where: { idempotencyKey: { startsWith: keyPrefix } },
        select: { status: true },
      });
      states = deliveries.map((delivery) => delivery.status);
      if (states.some((state) => state === 'SENT')) break;
      if (states.length > 0 && states.every((state) => state === 'FAILED' || state === 'DROPPED')) {
        break;
      }
      await sleep(3000);
    }
    const count = (state) => states.filter((value) => value === state).length;
    console.log(
      `host-alert: ${alert.id} queued ${row?.queued ?? 0}, sent ${count('SENT')}, ` +
        `pending ${count('PENDING')}, failed ${count('FAILED') + count('DROPPED')}.`,
    );
    if (count('SENT') + count('PENDING') > 0) return 0;
    return 4;
  } catch (error) {
    // The message of a database error names no secret, but its cause may
    // quote the connection; only the kind is printed.
    console.error(`host-alert: failed (${error instanceof Error ? error.name : 'error'})`);
    return 1;
  } finally {
    await prisma.$disconnect();
  }
}

process.exitCode = await main();
