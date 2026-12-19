/**
 * Turns tokens into simple commands: the words, the leading assignments and
 * the redirections of each, the loops it sits in and whether it feeds a pipe.
 * Every command substitution becomes commands of its own that share the loops
 * around the word they came from, so a `pgrep` inside `until [ "$(…)" ]`
 * still counts as the loop's condition.
 */

export const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)(\[[^\]]*\])?\+?=/;

const RESERVED_START = new Set(['if', 'then', 'else', 'elif', 'do', '!', 'time', '{', 'coproc']);
const BLOCK_CLOSES = new Map([
  ['fi', ['if']],
  ['done', ['loop', 'for']],
  ['esac', ['case']],
  ['}', ['{']],
]);
const SEPARATORS = new Set([';', '&&', '||', '&', '|', '|&']);
const CASE_ENDS = new Set([';;', ';&', ';;&']);

class Structurer {
  constructor(loopIds, state, underTimeout) {
    this.loopIds = loopIds;
    this.state = state;
    this.underTimeout = underTimeout;
    this.commands = [];
    this.stack = [];
    this.current = null;
    this.pipeNext = false;
    this.last = null;
    this.skip = null; // 'for' | 'case-subject' | 'case-pattern' | '[['
  }

  run(tokens) {
    for (let k = 0; k < tokens.length; k++) {
      const t = tokens[k];
      if (t.type === 'op') k += this.op(t, tokens[k + 1]);
      else if (t.type === 'redir') this.redir(t);
      else k += this.word(t);
    }
    this.finish(null);
    return this.commands;
  }

  enclosingLoops() {
    return [...this.loopIds, ...this.stack.filter((f) => f.loop !== undefined).map((f) => f.loop)];
  }

  begin() {
    if (!this.current) {
      this.current = {
        words: [],
        assigns: [],
        redirs: [],
        loops: this.enclosingLoops(),
        pipeFrom: this.pipeNext,
        pipeSource: this.pipeNext ? this.last : null,
        pipeTo: false,
      };
      this.pipeNext = false;
    }
    return this.current;
  }

  nested(subs, loops) {
    for (const sub of subs)
      this.commands.push(...structure(sub, loops, this.state, this.underTimeout));
  }

  finish(op) {
    const cmd = this.current;
    this.current = null;
    if (op === '|' || op === '|&') this.pipeNext = true;
    if (!cmd) return;
    if (op === '|' || op === '|&') cmd.pipeTo = true;
    this.last = cmd;
    this.commands.push(cmd);
    this.nested(
      cmd.words.flatMap((w) => w.subs),
      cmd.loops,
    );
    this.nested(
      cmd.assigns.flatMap((a) => a.value.subs),
      cmd.loops,
    );
    this.nested(
      cmd.redirs.flatMap((r) => [...(r.target?.subs ?? []), ...(r.bodySubs ?? [])]),
      cmd.loops,
    );
  }

  popTo(kinds) {
    for (let j = this.stack.length - 1; j >= 0; j--) {
      if (kinds.includes(this.stack[j].kind)) {
        this.stack.splice(j);
        return;
      }
    }
  }

  /** An operator; returns how many tokens beyond it were consumed. */
  op(t, next) {
    if (this.skip === 'case-pattern') {
      if (t.op === ')') this.skip = null;
      return 0;
    }
    if (CASE_ENDS.has(t.op)) {
      this.finish(t.op);
      if (this.stack.at(-1)?.kind === 'case') this.skip = 'case-pattern';
      return 0;
    }
    if (this.skip === 'for' || this.skip === '[[') {
      if (!SEPARATORS.has(t.op)) return 0;
      this.skip = null;
    }
    return this.paren(t, next);
  }

  paren(t, next) {
    if (t.op === '(') {
      // `name()` starts a function definition, not a subshell.
      if (this.current?.words.length === 1 && next?.type === 'op' && next.op === ')') {
        this.current = null;
        return 1;
      }
      this.finish(t.op);
      this.stack.push({ kind: '(' });
      return 0;
    }
    this.finish(t.op);
    if (t.op === ')') this.popTo(['(']);
    return 0;
  }

  redir(t) {
    if (this.skip !== 'case-pattern') this.begin().redirs.push(t);
  }

  subsOnly(word) {
    this.nested(word.subs, this.enclosingLoops());
  }

  /** A word while a construct is being skipped; returns whether it was consumed. */
  skipping(t) {
    const bare = !t.quoted;
    switch (this.skip) {
      case 'case-pattern':
        if (bare && t.text === 'esac') {
          this.skip = null;
          this.popTo(['case']);
        }
        return true;
      case 'for':
        this.subsOnly(t);
        if (bare && t.text === 'do') this.skip = null;
        return true;
      case '[[':
        this.subsOnly(t);
        if (bare && t.text === ']]') this.skip = null;
        return true;
      case 'case-subject':
        this.subsOnly(t);
        if (bare && t.text === 'in') this.skip = 'case-pattern';
        return true;
      default:
        return false;
    }
  }

  atStart() {
    const c = this.current;
    return !c || (c.words.length === 0 && c.assigns.length === 0 && c.redirs.length === 0);
  }

  /** A reserved word at the start of a command; returns tokens consumed + 1, or 0 when it is none. */
  keyword(t) {
    const text = t.text;
    if (RESERVED_START.has(text)) {
      if (text === '{' || text === 'if') this.stack.push({ kind: text });
      return 1;
    }
    if (text === 'while' || text === 'until') {
      this.state.loops.push({
        kind: text,
        underTimeout: this.underTimeout,
        sleep: false,
        pgrep: false,
        pgrepF: false,
      });
      this.stack.push({ kind: 'loop', loop: this.state.loops.length - 1 });
      return 1;
    }
    const skips = { for: 'for', select: 'for', case: 'case-subject', '[[': '[[' };
    if (Object.hasOwn(skips, text)) {
      if (text !== '[[') this.stack.push({ kind: text === 'case' ? 'case' : 'for' });
      this.skip = skips[text];
      return 1;
    }
    if (text === 'function') return 2;
    if (BLOCK_CLOSES.has(text)) {
      this.popTo(BLOCK_CLOSES.get(text));
      // Redirections after `done` and friends belong to the block: kept as a command of their own.
      this.current = {
        words: [],
        assigns: [],
        redirs: [],
        loops: this.enclosingLoops(),
        pipeFrom: false,
        pipeTo: false,
      };
      return 1;
    }
    return 0;
  }

  /** A word; returns how many tokens beyond it were consumed. */
  word(t) {
    if (this.skipping(t)) return 0;
    if (this.atStart() && !t.quoted) {
      const used = this.keyword(t);
      if (used) return used - 1;
    }
    const cmd = this.begin();
    if (cmd.words.length === 0 && ASSIGNMENT.test(t.raw)) {
      const name = ASSIGNMENT.exec(t.text)[1];
      const afterEq = t.raw.slice(t.raw.indexOf('=') + 1);
      cmd.assigns.push({
        name,
        value: {
          ...t,
          text: t.text.slice(t.text.indexOf('=') + 1),
          tilde: afterEq.startsWith('~'),
        },
      });
      return 0;
    }
    cmd.words.push(t);
    return 0;
  }
}

/** The simple commands of `tokens`, with loops recorded in `state.loops`. */
export function structure(tokens, loopIds, state, underTimeout) {
  return new Structurer(loopIds, state, underTimeout).run(tokens);
}
