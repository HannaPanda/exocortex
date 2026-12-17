import { describe, expect, it } from 'vitest';

import { decide, encodeAnswer, parseQuery, TYPE_A, TYPE_AAAA, ZONE } from '../target/dns.mjs';

const ADDRESSES = { publicAddress: '192.88.99.53', privateAddress: '172.30.0.5' };

/** A query as a stub resolver sends it: one question, recursion desired. */
function query(name: string, type: number, id = 0x1234): Buffer {
  const header = Buffer.from([id >> 8, id & 0xff, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0]);
  const labels = name
    .split('.')
    .map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]));
  const tail = Buffer.from([0, type >> 8, type & 0xff, 0, 1]);
  return Buffer.concat([header, ...labels, tail]);
}

describe('the target’s name server', () => {
  it('reads a question', () => {
    expect(parseQuery(query(`a.public.${ZONE}`, TYPE_A))).toMatchObject({
      id: 0x1234,
      name: `a.public.${ZONE}`,
      type: TYPE_A,
      klass: 1,
      recursionDesired: true,
    });
  });

  it('ignores an answer and anything that is not one plain question', () => {
    const answer = query(`a.public.${ZONE}`, TYPE_A);
    answer[2] = 0x81;
    expect(parseQuery(answer)).toBeNull();
    expect(parseQuery(Buffer.alloc(5))).toBeNull();
  });

  it('refuses every name outside its zone, so the lab still resolves nothing public', () => {
    expect(decide('example.com', TYPE_A, new Map(), ADDRESSES)).toEqual({ rcode: 5 });
    expect(decide(`x.public.${ZONE}.evil.example`, TYPE_A, new Map(), ADDRESSES)).toEqual({
      rcode: 5,
    });
  });

  it('answers each mode with its address', () => {
    const seen = new Map<string, number>();
    expect(decide(`a.public.${ZONE}`, TYPE_A, seen, ADDRESSES).address).toBe('192.88.99.53');
    expect(decide(`a.private.${ZONE}`, TYPE_A, seen, ADDRESSES).address).toBe('172.30.0.5');
    expect(decide(`a.loopback.${ZONE}`, TYPE_A, seen, ADDRESSES).address).toBe('127.0.0.1');
    expect(decide(`a.unknown.${ZONE}`, TYPE_A, seen, ADDRESSES)).toEqual({ rcode: 3 });
  });

  it('answers a rebinding name publicly once, then privately', () => {
    const seen = new Map<string, number>();
    const name = `r1.rebind.${ZONE}`;
    expect(decide(name, TYPE_AAAA, seen, ADDRESSES)).toEqual({ rcode: 0 });
    expect(decide(name, TYPE_A, seen, ADDRESSES).address).toBe('192.88.99.53');
    expect(decide(name, TYPE_A, seen, ADDRESSES).address).toBe('172.30.0.5');
    expect(decide(name, TYPE_A, seen, ADDRESSES).address).toBe('172.30.0.5');
    // Another name starts over.
    expect(decide(`r2.rebind.${ZONE}`, TYPE_A, seen, ADDRESSES).address).toBe('192.88.99.53');
  });

  it('writes an answer with TTL 0 that points back at the question', () => {
    const message = query(`a.public.${ZONE}`, TYPE_A, 0xbeef);
    const parsed = parseQuery(message);
    if (parsed === null) throw new Error('unparsed');
    const answer = encodeAnswer(message, parsed, { rcode: 0, address: '192.88.99.53' });
    expect(answer.readUInt16BE(0)).toBe(0xbeef);
    expect(answer.readUInt16BE(2) & 0x8000).toBe(0x8000);
    expect(answer.readUInt16BE(6)).toBe(1);
    const record = answer.subarray(parsed.questionEnd);
    expect(record.readUInt16BE(0)).toBe(0xc00c);
    expect(record.readUInt32BE(6)).toBe(0);
    expect([...record.subarray(12, 16)]).toEqual([192, 88, 99, 53]);
  });
});
