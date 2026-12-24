import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { deployValues, renderAll, renderTemplate } from './render-deploy.mjs';

const installation = {
  root: '/srv/apps/exocortex',
  user: 'exo',
  environmentFile: '# APP_URL=https://old.example.org\nAPP_URL="https://wiki.example.org"\n',
};

describe('deployValues', () => {
  it('reads everything from the installation', () => {
    expect(deployValues(installation)).toEqual({
      ROOT: '/srv/apps/exocortex',
      PARENT: '/srv/apps',
      USER: 'exo',
      DOMAIN: 'wiki.example.org',
    });
  });

  it.each([
    ['no address', { environmentFile: 'SMTP_HOST=x\n' }],
    ['a host that is no domain', { environmentFile: 'APP_URL=http://localhost:3210\n' }],
    ['a bare address', { environmentFile: 'APP_URL=http://192.0.2.7\n' }],
    ['a path with a space', { root: '/srv/my wiki' }],
    ['a path that could add a directive', { root: '/srv/a\nUser=root' }],
    ['a place right under the root', { root: '/exocortex' }],
    ['a home directory, which the units hide', { root: '/home/exo/exocortex' }],
    ['root as the account', { user: 'root' }],
    ['a name that is no account', { user: 'exo;id' }],
  ])('refuses %s', (_, change) => {
    expect(() => deployValues({ ...installation, ...change })).toThrow();
  });
});

describe('the files under deploy/', () => {
  const rendered = renderAll(join(import.meta.dirname, '..', 'deploy'), deployValues(installation));

  it('hide the directory of the repository from the container broker', () => {
    const broker = rendered.find(([path]) => path.endsWith('exocortex-sandbox.service'));
    expect(broker?.[1].split('\n')).toContain('InaccessiblePaths=/srv/apps');
  });

  it('leave no placeholder and name no host of their own', () => {
    expect(rendered.length).toBeGreaterThan(6);
    for (const [path, text] of rendered) {
      expect(text, path).not.toContain('@EXOCORTEX_');
      expect(text, path).not.toMatch(/\/var\/www\/exocortex|\/home\/|exocortex\.app/);
    }
  });

  it('refuse a placeholder nobody fills in', () => {
    expect(() => renderTemplate('User=@EXOCORTEX_OWNER@', deployValues(installation))).toThrow(
      'Unknown placeholder',
    );
  });
});
