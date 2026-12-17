/**
 * A client for the container broker's socket (issue #180, stage 3b of issue
 * #181), written from the protocol's description in ADR-081 and
 * `packages/sandbox/src/protocol.ts`, not imported from it: the lab tests the
 * broker from the outside, and a client sharing the broker's code would pass
 * whenever both shared a mistake (ADR-133, point 7).
 *
 * The wire: one line of JSON (the request), then frames, each a type byte, a
 * four-byte big-endian length and the payload. The client sends stdin as type
 * 4 and its end as type 5; the broker answers stdout (1), stderr (2) and,
 * last, the exit (3) as JSON.
 */
import { connect } from 'node:net';

export const FRAME_STDOUT = 1;
export const FRAME_STDERR = 2;
export const FRAME_EXIT = 3;
export const FRAME_STDIN_END = 5;

/**
 * @param {number} type
 * @param {Buffer} payload
 */
export function frame(type, payload) {
  const header = Buffer.alloc(5);
  header.writeUInt8(type, 0);
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

/**
 * Splits a byte stream into frames, however it was cut. Keeps the remainder.
 */
export class Frames {
  constructor() {
    /** @type {Buffer} */
    this.pending = Buffer.alloc(0);
  }

  /**
   * @param {Buffer} chunk
   * @returns {{ type: number, payload: Buffer }[]}
   */
  push(chunk) {
    this.pending = Buffer.concat([this.pending, chunk]);
    const frames = [];
    while (this.pending.length >= 5) {
      const length = this.pending.readUInt32BE(1);
      if (this.pending.length < 5 + length) break;
      frames.push({
        type: this.pending.readUInt8(0),
        payload: this.pending.subarray(5, 5 + length),
      });
      this.pending = this.pending.subarray(5 + length);
    }
    return frames;
  }
}

/**
 * @typedef {object} BrokerAnswer
 * @property {string} stdout
 * @property {string} stderr
 * @property {{ exitCode: number | null, refused?: string } | null} exit  null when none arrived
 */

/**
 * Sends one request line as it is (so a case can send a malformed one) and
 * an empty stdin, and collects the answer until the broker ends the
 * connection or `timeoutMs` passes.
 *
 * @param {string} socketPath
 * @param {string} requestLine without the newline
 * @param {number} timeoutMs
 * @returns {Promise<BrokerAnswer>}
 */
export function ask(socketPath, requestLine, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    const frames = new Frames();
    let stdout = '';
    let stderr = '';
    /** @type {BrokerAnswer['exit']} */
    let exit = null;
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`the broker gave no answer within ${timeoutMs} ms`));
    }, timeoutMs);
    socket.on('connect', () => {
      socket.write(`${requestLine}\n`);
      socket.write(frame(FRAME_STDIN_END, Buffer.alloc(0)));
    });
    socket.on('data', (chunk) => {
      for (const { type, payload } of frames.push(chunk)) {
        if (type === FRAME_STDOUT) stdout += payload.toString('utf8');
        else if (type === FRAME_STDERR) stderr += payload.toString('utf8');
        else if (type === FRAME_EXIT) exit = JSON.parse(payload.toString('utf8'));
      }
    });
    socket.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.on('close', () => {
      clearTimeout(timer);
      resolve({ stdout, stderr, exit });
    });
  });
}
