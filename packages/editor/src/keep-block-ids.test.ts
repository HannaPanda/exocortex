import { describe, expect, it } from 'vitest';

import { applyBlockRangeEditToState } from './block-range';
import { type ProseMirrorDocument, type ProseMirrorNode } from './contract';
import { keepBlockIds } from './keep-block-ids';
import { parseMarkdown, serializeMarkdown } from './markdown';
import { resolvePatchEdits } from './page-edit';
import { writtenTopLevelBlocks } from './written-blocks';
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
    const content = keepBlockIds(step.rewrites ?? [], parsed, step.markdown);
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

  it('stay with headings and links, which a stored page spells with defaults', () => {
    const sections = patch(
      stateOf('## A', '', 'text a', '', '## B', '', 'text b'),
      '## A\n\ntext a\n\n',
      '',
    );
    expect(idsByText(sections.after).get('heading:B')).toEqual(
      idsByText(sections.page).get('heading:B'),
    );

    const links = patch(
      stateOf('- [eins](https://a.example)', '- [zwei](https://b.example)', '- [[Drei]]'),
      '- [eins](https://a.example)\n',
      '- neu\n- [null](https://n.example)\n',
    );
    const [was, now] = [idsByText(links.page), idsByText(links.after)];
    expect(now.get('listItem:zwei')).toEqual(was.get('listItem:zwei'));
    expect(allIds(links.page)).toEqual(
      expect.arrayContaining(
        ((links.after.content ?? [])[0]?.content ?? [])
          .slice(-2)
          .map((item) => item.attrs?.blockId),
      ),
    );
  });

  it('go along when a list is written back in another order', () => {
    const { page, after } = patch(
      stateOf('- eins', '- zwei', '- drei'),
      '- eins\n- zwei\n- drei',
      '- drei\n- eins\n- zwei',
    );
    const [was, now] = [idsByText(page), idsByText(after)];
    for (const key of ['listItem:eins', 'listItem:zwei', 'listItem:drei']) {
      expect(now.get(key), key).toEqual(was.get(key));
    }
  });

  it('are new for a top-level block that changed places, so an undo sees the move', () => {
    const { page, after } = patch(stateOf('A', '', 'B', '', 'C'), 'A\n\nB\n\nC', 'C\n\nA\n\nB');
    const [was, now] = [idsByText(page), idsByText(after)];
    expect(now.get('paragraph:A')).toEqual(was.get('paragraph:A'));
    expect(now.get('paragraph:B')).toEqual(was.get('paragraph:B'));
    expect(now.get('paragraph:C')).not.toEqual(was.get('paragraph:C'));
    expect(writtenTopLevelBlocks(page, after).length).toBeGreaterThan(0);
  });

  it('are new where nothing says which block a reworded one was', () => {
    const { page, after } = patch(stateOf('- a', '- b', '- c'), '- a\n- b', '- x');
    expect(idsByText(page).get('listItem:c')).toEqual(idsByText(after).get('listItem:c'));
    expect(allIds(page)).not.toContain(idsByText(after).get('listItem:x')?.[0]);
  });

  it('give way to one the author wrote', () => {
    const { page, after } = patch(LIST, '- drei', '- drei ^meinanker01');
    expect(allIds(after)).toContain('meinanker01');
    // An identifier moved by hand is not handed out a second time.
    const taken = idsByText(page).get('paragraph:eins')?.[0] ?? '';
    const moved = patch(LIST, '- drei', `- drei ^${taken}`);
    expect(new Set(allIds(moved.after)).size).toBe(allIds(moved.after).length);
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
