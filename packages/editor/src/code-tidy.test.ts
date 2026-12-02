// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';

import { tidyCode, tidyCodeBlockAt } from './code-tidy';
import { buildEditorExtensions } from './extensions';

describe('tidyCode (issue #324)', () => {
  it('removes whitespace at line ends and empty lines at both edges', () => {
    expect(tidyCode('\n  \n\tconst a = 1;  \n\n  return a;\t\n \n', 'typescript')).toBe(
      '\tconst a = 1;\n\n  return a;',
    );
  });

  it('never touches indentation or empty lines between the code', () => {
    const python = 'def f():\n\tif x:\n\t    return 1\n\n\n    return 2';
    expect(tidyCode(python, 'python')).toBe(python);
    const yaml = 'a:\n  b: 1\n\n  c:\n    - d';
    expect(tidyCode(yaml, 'yaml')).toBe(yaml);
  });

  it('turns Windows line ends into plain ones', () => {
    expect(tidyCode('a\r\nb  \r\n', '')).toBe('a\nb');
  });

  it('keeps a Markdown hard break and removes other trailing whitespace', () => {
    expect(tidyCode('first line  \nsecond\t\nthird \n   \n', 'markdown')).toBe(
      'first line  \nsecond\nthird',
    );
    expect(tidyCode('x  ', 'md')).toBe('x  ');
  });

  it('keeps a diff exactly as it is apart from truly empty edge lines', () => {
    const diff = '@@ -1,3 +1,3 @@\n a\r\n \n-b \n+c';
    expect(tidyCode(`\n${diff}\n\n`, 'diff')).toBe(diff);
    expect(tidyCode(`${diff}\n `, 'patch')).toBe(`${diff}\n `);
  });

  it('leaves tidy code unchanged and empties a block of only whitespace', () => {
    expect(tidyCode('ok', 'bash')).toBe('ok');
    expect(tidyCode(' \n\t\n', 'bash')).toBe('');
  });
});

describe('tidyCodeBlockAt', () => {
  let editor: Editor | null = null;
  afterEach(() => {
    editor?.destroy();
    editor = null;
  });

  function codeBlockPos(instance: Editor): number {
    let found = -1;
    instance.state.doc.descendants((node, pos) => {
      if (found < 0 && node.type.name === 'codeBlock') found = pos;
      return found < 0;
    });
    return found;
  }

  function withCode(code: string, language = ''): Editor {
    editor = new Editor({
      extensions: buildEditorExtensions(),
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
          {
            type: 'codeBlock',
            attrs: { language, blockId: 'k3p9x2m7q4wd' },
            content: code.length > 0 ? [{ type: 'text', text: code }] : [],
          },
        ],
      },
    });
    return editor;
  }

  it('tidies the block in one transaction and keeps its attributes', () => {
    const instance = withCode('\nlet a = 1;   \nlet b = 2;\n\n', 'javascript');
    const pos = codeBlockPos(instance);
    const tr = instance.state.tr;
    expect(tidyCodeBlockAt(tr, pos)).toBe(true);
    instance.view.dispatch(tr);
    const node = instance.state.doc.nodeAt(pos);
    expect(node?.textContent).toBe('let a = 1;\nlet b = 2;');
    expect(node?.attrs.language).toBe('javascript');
    expect(node?.attrs.blockId).toBe('k3p9x2m7q4wd');
    expect(instance.state.doc.firstChild?.textContent).toBe('before');
  });

  it('changes nothing for tidy code or where no code block stands', () => {
    const instance = withCode('tidy();');
    const tr = instance.state.tr;
    expect(tidyCodeBlockAt(tr, codeBlockPos(instance))).toBe(false);
    expect(tidyCodeBlockAt(tr, 0)).toBe(false);
    expect(tr.docChanged).toBe(false);
  });

  it('empties a block holding only whitespace', () => {
    const instance = withCode('  \n\t');
    const pos = codeBlockPos(instance);
    const tr = instance.state.tr;
    expect(tidyCodeBlockAt(tr, pos)).toBe(true);
    instance.view.dispatch(tr);
    expect(instance.state.doc.nodeAt(pos)?.type.name).toBe('codeBlock');
    expect(instance.state.doc.nodeAt(pos)?.textContent).toBe('');
  });
});
