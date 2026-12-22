import { describe, expect, it } from 'vitest';

import { applyBlockRangeEditToState } from './block-range';
import { type ProseMirrorDocument, type ProseMirrorNode } from './contract';
import { keepBlockIds } from './keep-block-ids';
import { parseMarkdown, serializeMarkdown } from './markdown';
import { resolvePatchEdits } from './page-edit';
import { proseMirrorJsonToYjsState, yjsStateToProseMirrorJson } from './yjs';

/** Each addressable block's identifier under the text it holds itself. */
function idsByText(document: ProseMirrorDocument): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const textOf = (node: ProseMirrorNode): string =>
    node.text ?? (node.content ?? []).map(textOf).join('|');
  const visit = (node: ProseMirrorNode): void => {
    const id = node.attrs?.blockId;
    if (typeof id === 'string') {
      const key = `${node.type}:${textOf(node)}`;
      found.set(key, [...(found.get(key) ?? []), id]);
    }
    for (const child of node.content ?? []) visit(child);
  };
  for (const node of document.content ?? []) visit(node);
  return found;
}

function allIds(document: ProseMirrorDocument): string[] {
  return [...idsByText(document).values()].flat();
}

/** A patch as the API carries it out: resolved, parsed, applied to the state. */
function patch(state: Uint8Array, oldText: string, newText: string, replaceAll = false) {
  const page = yjsStateToProseMirrorJson(state);
  const resolved = resolvePatchEdits(page, { oldText, newText, replaceAll });
  if (!resolved.ok) throw new Error(resolved.reason);
  let next = state;
  for (const step of resolved.value) {
    const parsed = parseMarkdown(step.markdown).document;
    const content = { ...parsed, content: keepBlockIds(step.rewrites ?? [], parsed.content ?? []) };
    next = applyBlockRangeEditToState(next, content, step.edit).yjsState;
  }
  return { page, after: yjsStateToProseMirrorJson(next) };
}

const stateOf = (...lines: string[]): Uint8Array =>
  proseMirrorJsonToYjsState(parseMarkdown(lines.join('\n')).document);

const LIST = stateOf('- eins', '- zwei', '  - zwei a', '  - zwei b', '- drei');

describe('the identifiers of a patched block (issue #452)', () => {
  it('stay with every item of the list, the changed one included', () => {
    const { page, after } = patch(LIST, 'zwei a', 'zwei A');
    expect(serializeMarkdown(after)).toContain('zwei A');
    expect(allIds(after).sort()).toEqual(allIds(page).sort());
    expect(idsByText(after).get('listItem:zwei A')).toEqual(idsByText(page).get('listItem:zwei a'));
  });

  it('stay with the other items when an item is added or removed', () => {
    for (const [oldText, newText] of [
      ['- eins', '- neu\n- eins'],
      ['- eins\n', ''],
    ] as const) {
      const { page, after } = patch(LIST, oldText, newText);
      const [was, now] = [idsByText(page), idsByText(after)];
      for (const key of ['listItem:zwei|zwei a|zwei b', 'listItem:zwei b', 'listItem:drei']) {
        expect(now.get(key), key).toEqual(was.get(key));
      }
      expect(new Set(allIds(after)).size).toBe(allIds(after).length);
    }
  });

  it('stay in place between two changes that both add an item', () => {
    const state = stateOf('- x', '- mitte', '- x', '- ende');
    const { page, after } = patch(state, '- x', '- x1\n- x2', true);
    const [was, now] = [idsByText(page), idsByText(after)];
    expect(now.get('listItem:mitte')).toEqual(was.get('listItem:mitte'));
    expect(now.get('listItem:ende')).toEqual(was.get('listItem:ende'));
    expect(new Set(allIds(after)).size).toBe(allIds(after).length);
  });

  it.each([
    ['a table', ['| A | B |', '| --- | --- |', '| eins | zwei |', '| drei | vier |']],
    ['a task list', ['- [ ] eins', '- [x] zwei', '- [ ] drei']],
    ['a callout', ['> [!info] Titel', '> eins', '>', '> zwei']],
  ])('stay in %s', (_name, lines) => {
    const { page, after } = patch(stateOf(...lines), 'zwei', 'zwo');
    expect(serializeMarkdown(after)).toContain('zwo');
    expect(allIds(after).sort()).toEqual(allIds(page).sort());
  });

  it('are not used twice when a block moved out of the range meanwhile', () => {
    const page = yjsStateToProseMirrorJson(LIST);
    const list = (page.content ?? [])[0] as ProseMirrorNode;
    const moved = (list.content ?? [])[2] as ProseMirrorNode;
    // The living page: "drei" has been dragged into a list of its own.
    const living = proseMirrorJsonToYjsState({
      type: 'doc',
      content: [
        { ...list, content: (list.content ?? []).slice(0, 2) },
        { type: 'paragraph', attrs: { blockId: 'trenner00000' } },
        { type: 'bulletList', attrs: { blockId: 'neueliste000' }, content: [moved] },
      ],
    });
    const applied = applyBlockRangeEditToState(
      living,
      { type: 'doc', content: [list] },
      { fromBlockId: list.attrs?.blockId as string, toBlockId: null, placement: 'replace' },
    );
    const ids = allIds(applied.proseMirrorJson);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain(moved.attrs?.blockId);
  });
});
