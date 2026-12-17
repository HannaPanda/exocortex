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
 *                          private address instead.
 *   HTTP on port 8081      the control the suite reads: the log of questions
 *                          and requests, and a reset.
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

function main() {
  const addresses = ownAddresses();
  /** @type {Map<string, number>} */
  const seen = new Map();
  /** @type {{ name: string, type: number, answer: string | null }[]} */
  let questions = [];
  /** @type {{ path: string, localAddress: string, userAgent: string }[]} */
  let requests = [];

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
