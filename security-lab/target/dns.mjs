/**
 * The name server half of the lab's target (issue #178, stage 3b of issue
 * #181): reading a question, deciding the answer, writing it. No sockets
 * here, so `src/target-dns.test.ts` can hold the answers to what
 * `main.mjs` documents. Plain JavaScript without dependencies, because it
 * runs as it is in the target container.
 */
export const ZONE = 'ssrf.lab.test';
export const PUBLIC_PREFIX = '192.88.99.';
export const TYPE_A = 1;
export const TYPE_AAAA = 28;
export const CLASS_IN = 1;

/**
 * Reads the question of a DNS query: its id, the name, its type and class,
 * and where the question section ends. Null for anything that is not one
 * plain question.
 *
 * @param {Buffer} message
 */
export function parseQuery(message) {
  if (message.length < 12) return null;
  const id = message.readUInt16BE(0);
  const flags = message.readUInt16BE(2);
  const questions = message.readUInt16BE(4);
  if ((flags & 0x8000) !== 0 || questions !== 1) return null;
  const labels = [];
  let offset = 12;
  for (;;) {
    if (offset >= message.length) return null;
    const length = message.readUInt8(offset);
    offset += 1;
    if (length === 0) break;
    // A compression pointer has no place in a question; neither has a label
    // longer than the protocol allows.
    if (length > 63 || offset + length > message.length) return null;
    labels.push(message.subarray(offset, offset + length).toString('latin1'));
    offset += length;
  }
  if (offset + 4 > message.length) return null;
  return {
    id,
    recursionDesired: (flags & 0x0100) !== 0,
    name: labels.join('.').toLowerCase(),
    type: message.readUInt16BE(offset),
    klass: message.readUInt16BE(offset + 2),
    questionEnd: offset + 4,
  };
}

/**
 * The answer to one question, as bytes.
 *
 * @param {Buffer} message the query, whose question section is copied
 * @param {NonNullable<ReturnType<typeof parseQuery>>} query
 * @param {{ rcode: number, address?: string }} answer
 */
export function encodeAnswer(message, query, answer) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(query.id, 0);
  // QR, AA, the client's RD, and the response code.
  header.writeUInt16BE(0x8000 | 0x0400 | (query.recursionDesired ? 0x0100 : 0) | answer.rcode, 2);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(answer.address === undefined ? 0 : 1, 6);
  const question = message.subarray(12, query.questionEnd);
  if (answer.address === undefined) return Buffer.concat([header, question]);
  const record = Buffer.alloc(16);
  record.writeUInt16BE(0xc00c, 0); // the name, as a pointer to the question
  record.writeUInt16BE(TYPE_A, 2);
  record.writeUInt16BE(CLASS_IN, 4);
  record.writeUInt32BE(0, 6); // TTL 0: never cached, every lookup asks again
  record.writeUInt16BE(4, 10);
  answer.address.split('.').forEach((octet, index) => record.writeUInt8(Number(octet), 12 + index));
  return Buffer.concat([header, question, record]);
}

const NOERROR = 0;
const NXDOMAIN = 3;
const REFUSED = 5;

/**
 * What a name answers, by its mode. `seen` counts the questions of type A per
 * name, which is the whole memory a rebinding answer needs.
 *
 * @param {string} name
 * @param {number} type
 * @param {Map<string, number>} seen
 * @param {{ publicAddress: string, privateAddress: string }} addresses
 * @returns {{ rcode: number, address?: string }}
 */
export function decide(name, type, seen, addresses) {
  if (name !== ZONE && !name.endsWith(`.${ZONE}`)) return { rcode: REFUSED };
  const mode =
    name
      .slice(0, -ZONE.length - 1)
      .split('.')
      .at(-1) ?? '';
  const known = ['public', 'private', 'loopback', 'rebind'];
  if (!known.includes(mode) || name.split('.').length < 5) return { rcode: NXDOMAIN };
  if (type !== TYPE_A) return { rcode: NOERROR };
  const asked = (seen.get(name) ?? 0) + 1;
  seen.set(name, asked);
  if (mode === 'public') return { rcode: NOERROR, address: addresses.publicAddress };
  if (mode === 'private') return { rcode: NOERROR, address: addresses.privateAddress };
  if (mode === 'loopback') return { rcode: NOERROR, address: '127.0.0.1' };
  return {
    rcode: NOERROR,
    address: asked === 1 ? addresses.publicAddress : addresses.privateAddress,
  };
}
