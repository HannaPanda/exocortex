/**
 * Ending processes and waiting for them (issue #419): no process ended by a
 * pattern, no wait that has no end of its own.
 */

import { basename } from 'node:path';

import { M, refuse } from './messages.mjs';
import { PATTERN_KILLERS, PROCESS_FINDERS, shortHas } from './words.mjs';

/** Index of the first target of `kill`, or -1 when it ends nothing (`-l`, signal 0). */
function killTargetsFrom(args) {
  const t = args[0]?.text;
  if (!t || !t.startsWith('-') || t === '--') return 0;
  if (['-l', '-L', '--list', '--table'].includes(t)) return -1;
  const valued = ['-s', '-n', '--signal'].includes(t);
  // Signal 0 asks whether a process exists and ends nothing.
  if (t === '-0' || (valued && args[1]?.text === '0')) return -1;
  return valued ? 2 : 1;
}

function checkKillTarget(a, ctx) {
  if (a.subs.length) {
    const inner = a.subs
      .flat()
      .filter((tok) => tok.type === 'word')
      .map((tok) => basename(tok.text));
    if (inner.some((n) => PROCESS_FINDERS.has(n))) refuse(M.kill);
    ctx.info.kills = true;
    return;
  }
  if (a.dynamic) {
    ctx.info.kills = true;
    return;
  }
  if (a.text === '--' || a.text.startsWith('%')) return;
  if (/^-?\d+$/.test(a.text) && Number(a.text) <= 1) refuse(M.killAll);
  if (a.text.startsWith('-') && !/^\d+$/.test(a.text)) refuse(M.killAll);
}

function checkKill(args, _prefix, _meta, ctx) {
  if (ctx.fromXargs) refuse(M.kill);
  const from = killTargetsFrom(args);
  if (from < 0) return;
  for (const a of args.slice(from)) checkKillTarget(a, ctx);
}

function markLoops(meta, ctx, field) {
  for (const id of meta.cmd?.loops ?? ctx.loopIds) {
    if (ctx.state.loops[id]) ctx.state.loops[id][field] = true;
  }
}

function checkPgrep(args, _prefix, meta, ctx) {
  ctx.info.finders.push(meta.cmd);
  markLoops(meta, ctx, 'pgrep');
  if (args.some((a) => a.text === '-f' || a.text === '--full' || shortHas(a.text, 'f')))
    markLoops(meta, ctx, 'pgrepF');
}

function checkSleep(args, _prefix, meta, ctx) {
  if (args.some((a) => /^inf(inity)?$/i.test(a.text))) refuse(M.unbounded);
  markLoops(meta, ctx, 'sleep');
}

function checkTail(args, _prefix, _meta, ctx) {
  if (ctx.tool === 'Monitor' || ctx.underTimeout) return;
  const follow = args.some(
    (a) => a.text === '-F' || a.text.startsWith('--follow') || shortHas(a.text, 'f'),
  );
  if (follow && !args.some((a) => a.text.startsWith('--pid'))) refuse(M.tailFollow);
}

function checkFuser(args) {
  if (args.some((a) => a.text === '--kill' || shortHas(a.text, 'k'))) refuse(M.kill);
}

export const processRules = new Map([
  ['kill', checkKill],
  ['fuser', checkFuser],
  ['pgrep', checkPgrep],
  ['ps', (_args, _prefix, meta, ctx) => ctx.info.finders.push(meta.cmd)],
  ['pidof', (_args, _prefix, meta, ctx) => ctx.info.finders.push(meta.cmd)],
  ['sleep', checkSleep],
  ['tail', checkTail],
  ...[...PATTERN_KILLERS].map((name) => [name, () => refuse(M.kill)]),
]);
