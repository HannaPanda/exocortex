import { describe, expect, it } from 'vitest';

import {
  appendDelta,
  currentTurnLive,
  currentTurnText,
  endTurn,
  hasVisibleText,
  pendingSegments,
  replaceCurrentTurn,
  startStream,
} from './stream-segments';

describe('stream segments', () => {
  it('starts a new segment only after a turn that wrote something', () => {
    let stream = endTurn(startStream('r'));
    expect(stream.segments).toEqual([]);
    stream = appendDelta(stream, 'Eins');
    stream = endTurn(endTurn(stream));
    stream = appendDelta(stream, 'Zwei');
    expect(stream.segments).toEqual(['Eins', 'Zwei']);
    expect(currentTurnText(stream)).toBe('Zwei');
  });

  it('repairs the turn in flight from the worker and, before it wrote, the one before', () => {
    let stream = appendDelta(startStream('r'), 'Ei');
    expect(replaceCurrentTurn(stream, 'Eins').segments).toEqual(['Eins']);
    stream = endTurn(stream);
    expect(replaceCurrentTurn(stream, 'Eins').segments).toEqual(['Eins', '']);
    expect(replaceCurrentTurn(stream, 'Neu').segments).toEqual(['Ei', 'Neu']);
    expect(replaceCurrentTurn(stream, '').segments).toEqual(['Ei', '']);
  });

  it('matches stored answers in order, so a repeated sentence is not lost', () => {
    let stream = appendDelta(startStream('r'), 'Moment.');
    stream = appendDelta(endTurn(stream), 'Moment.');
    expect(pendingSegments(stream, ['Moment.'])).toEqual([{ index: 1, text: 'Moment.' }]);
  });

  /**
   * Issue #358: a turn in flight that has written nothing yet, between two
   * tool calls or before the first word, stood as an empty pill with a
   * cursor in it. It has no bubble now, live or over.
   */
  it('gives the turn in flight no bubble before its first visible word', () => {
    expect(pendingSegments(startStream('r'), [])).toEqual([]);
    const stream = endTurn(appendDelta(startStream('r'), 'Eins'));
    expect(pendingSegments(stream, ['Eins'])).toEqual([]);
    expect(pendingSegments(stream, [])).toEqual([{ index: 0, text: 'Eins' }]);
  });

  /**
   * Issue #358: the model on Cline Pass sends a blank line or two before
   * nearly every tool call. That turn left a segment of "\n\n" behind,
   * which the stored answers never matched (they skip blank ones), and its
   * bubble was an empty pill above the next sentence.
   */
  it('lets a turn of blank lines leave nothing behind', () => {
    let stream = appendDelta(startStream('r'), '\n\n');
    stream = endTurn(stream);
    expect(stream.segments).toEqual(['']);
    stream = appendDelta(stream, 'Ich suche nach Alpha.\n\n');
    stream = endTurn(stream);
    stream = appendDelta(stream, '\n\n');
    stream = endTurn(stream);
    stream = appendDelta(stream, 'Jetzt suche ich nach Beta.');
    expect(stream.segments).toEqual(['Ich suche nach Alpha.\n\n', 'Jetzt suche ich nach Beta.']);
    expect(pendingSegments(stream, ['Ich suche nach Alpha.\n\n'])).toEqual([
      { index: 1, text: 'Jetzt suche ich nach Beta.' },
    ]);
    // A blank segment that is still in flight has no bubble either.
    expect(pendingSegments(appendDelta(startStream('r'), '\n'), [])).toEqual([]);
  });

  it('puts the cursor only behind a turn that is still writing', () => {
    let stream = appendDelta(startStream('r'), 'Eins');
    expect(currentTurnLive(stream, 'r')).toBe(true);
    expect(currentTurnLive(stream, null)).toBe(false);
    expect(currentTurnLive(stream, 'other')).toBe(false);
    // Between two turns the last bubble is a finished one.
    stream = endTurn(stream);
    expect(currentTurnLive(stream, 'r')).toBe(false);
    expect(currentTurnLive(appendDelta(stream, ' \n'), 'r')).toBe(false);
  });

  it('reads blank lines as no text', () => {
    expect(hasVisibleText('\n\n')).toBe(false);
    expect(hasVisibleText(' ')).toBe(false);
    expect(hasVisibleText('\n\nJa')).toBe(true);
  });
});
