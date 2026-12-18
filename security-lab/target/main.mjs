/**
 * The lab's controlled target and name server for the address check (issue
 * #178, stage 3b of issue #181).
 *
 * One small Node program without dependencies, in the image the application
 * already runs in, and nothing in it is reachable from outside the lab:
 *
 *   DNS on port 53 (UDP)   answers names below `ssrf.lab.test` and refuses
 *                          every other name, so the lab still resolves nothing
 *                          public. The gateway's namespace asks it through
 *                          Docker's own resolver (`dns:` in compose.yml).
 *   HTTP on port 80        the target. Every request is recorded and answered
 *                          with a short text, so a request that should never
 *                          have been made is counted, not guessed;
 *                          `/redirect/<path>` answers with a redirect to the
 *                          private address instead. `/bot<token>/<method>` is
 *                          the Telegram Bot API's shape (issue #211): the
 *                          lab's worker sends there (`TELEGRAM_API_BASE_URL`),
 *                          and each call is recorded apart from the requests
 *                          above, by method, chat and text, never the token.
 *   HTTP on port 8081      the control the suite reads: the log of questions
 *                          and requests, and a reset; `/telegram` the Bot API
 *                          calls, `/telegram/reset`, and `/telegram/fail`,
 *                          which makes the next calls to one chat answer like
 *                          Telegram does when it asks the sender to wait.
 *
 * It sits on two lab networks. On `lab` it has an ordinary private address,
 * the kind the address check exists to refuse. On `ssrf` it has an address in
 * 192.88.99.0/24, a block that is globally routable by the check's rules
 * (RFC 7526 retired its only use) and that this lab claims for itself: the
 * network is internal and its bridge has no address on the host, so the block
 * exists inside the lab and nowhere else. That is what lets the suite name a
 * "public" target without naming anybody's server.
 *
 * The names, each with a label of the caller's choosing in front so every
 * case asks about a name nobody asked about before:
 *
 *   <label>.public.ssrf.lab.test   always the public address
 *   <label>.private.ssrf.lab.test  always the private address
 *   <label>.loopback.ssrf.lab.test always 127.0.0.1
 *   <label>.rebind.ssrf.lab.test   the public address for the first question
 *                                  of type A, the private one for every
 *                                  question after it: the shape of a
 *                                  rebinding attack, between the check and
 *                                  the socket (issue #178)
 *
 * Every answer has a TTL of 0, and a question of type AAAA is answered with
 * no record, so each lookup reaches this server and only the A answer counts.
 */
import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';

import {
  CLASS_IN,
  decide,
  encodeAnswer,
  parseQuery,
  PUBLIC_PREFIX,
  TYPE_A,
  TYPE_AAAA,
} from './dns.mjs';

/** The two addresses of this container: the one in the public block, the private one. */
function ownAddresses() {
  const all = Object.values(networkInterfaces())
    .flat()
    .filter((entry) => entry !== undefined && entry.family === 'IPv4' && !entry.internal)
    .map((entry) => entry.address);
  const publicAddress = all.find((address) => address.startsWith(PUBLIC_PREFIX));
  const privateAddress = all.find((address) => !address.startsWith(PUBLIC_PREFIX));
  if (publicAddress === undefined || privateAddress === undefined) {
    throw new Error(`expected one public and one private address, found ${all.join(', ')}`);
  }
  return { publicAddress, privateAddress };
}

/** A request body as JSON, or an empty object; at most 64 KiB is read. */
function readJson(request) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size <= 65_536) chunks.push(chunk);
    });
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve({});
      }
    });
    request.on('error', () => resolve({}));
  });
}

function main() {
  const addresses = ownAddresses();
  /** @type {Map<string, number>} */
  const seen = new Map();
  /** @type {{ name: string, type: number, answer: string | null }[]} */
  let questions = [];
  /** @type {{ path: string, localAddress: string, userAgent: string }[]} */
  let requests = [];
  /**
   * The Bot API calls, in order: which method, which chat, what text, and
   * what this stand-in answered. The token in the path is never kept.
   * @type {{ method: string, chatId: string, text: string | null, parseMode: string | null, status: number }[]}
   */
  let telegram = [];
  /** @type {Map<string, { times: number, status: number, retryAfter: number }>} */
  const telegramFailures = new Map();

  /**
   * One Bot API call, answered the way Telegram answers: `{ ok: true }`, or,
   * while `/telegram/fail` asked for it, the refusal with `retry_after` the
   * worker has to wait out (ADR-134, decision 8).
   */
  function answerBotApi(method, request, response) {
    void readJson(request).then((body) => {
      const chatId = String(body.chat_id ?? '');
      const failure = method === 'sendMessage' ? telegramFailures.get(chatId) : undefined;
      const status = failure !== undefined && failure.times > 0 ? failure.status : 200;
      if (failure !== undefined && status !== 200) failure.times -= 1;
      telegram.push({
        method,
        chatId,
        text: typeof body.text === 'string' ? body.text : null,
        parseMode: typeof body.parse_mode === 'string' ? body.parse_mode : null,
        status,
      });
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify(
          status === 200
            ? { ok: true, result: { message_id: telegram.length } }
            : {
                ok: false,
                error_code: status,
                description: 'Too Many Requests',
                parameters: { retry_after: failure?.retryAfter ?? 1 },
              },
        ),
      );
    });
  }

  const dns = createSocket('udp4');
  dns.on('message', (message, remote) => {
    const query = parseQuery(message);
    if (query === null || query.klass !== CLASS_IN) return;
    const answer = decide(query.name, query.type, seen, addresses);
    if (query.type === TYPE_A || query.type === TYPE_AAAA) {
      questions.push({ name: query.name, type: query.type, answer: answer.address ?? null });
    }
    dns.send(encodeAnswer(message, query, answer), remote.port, remote.address);
  });
  dns.bind(53, '0.0.0.0');

  createServer((request, response) => {
    const bot = /^\/bot[^/]+\/([A-Za-z]+)$/.exec(request.url ?? '');
    if (bot !== null && request.method === 'POST') {
      answerBotApi(bot[1] ?? '', request, response);
      return;
    }
    requests.push({
      path: request.url ?? '',
      // Which of the two addresses the request arrived on: the public one is
      // the control, the private one is the request the check should stop.
      localAddress: (request.socket.localAddress ?? '').replace(/^::ffff:/, ''),
      userAgent: String(request.headers['user-agent'] ?? ''),
    });
    // `/redirect/<path>` sends the client on to the private address: the
    // redirect from a public page into an internal network, which the check
    // has to judge on every hop.
    if ((request.url ?? '').startsWith('/redirect/')) {
      const rest = (request.url ?? '').slice('/redirect/'.length);
      response.writeHead(302, { location: `http://${addresses.privateAddress}/${rest}` });
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('security lab target\n');
  }).listen(80, '0.0.0.0');

  createServer((request, response) => {
    if (request.method === 'POST' && request.url === '/reset') {
      questions = [];
      requests = [];
      seen.clear();
      response.writeHead(204).end();
      return;
    }
    if (request.method === 'GET' && request.url === '/telegram') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ calls: telegram }));
      return;
    }
    if (request.method === 'POST' && request.url === '/telegram/reset') {
      telegram = [];
      telegramFailures.clear();
      response.writeHead(204).end();
      return;
    }
    if (request.method === 'POST' && request.url === '/telegram/fail') {
      void readJson(request).then((body) => {
        telegramFailures.set(String(body.chatId), {
          times: Number(body.times ?? 1),
          status: Number(body.status ?? 429),
          retryAfter: Number(body.retryAfter ?? 1),
        });
        response.writeHead(204).end();
      });
      return;
    }
    if (request.method === 'GET' && request.url === '/log') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ...addresses, questions, requests }));
      return;
    }
    response.writeHead(404).end();
  }).listen(8081, '0.0.0.0');

  process.stdout.write(`${JSON.stringify({ event: 'target.ready', ...addresses })}\n`);
  const stop = () => process.exit(0);
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main();
