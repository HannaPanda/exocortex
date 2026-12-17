import { describe, expect, it } from 'vitest';

import { parseUnit, unitAsJson } from './systemd-units.mjs';

describe('parseUnit', () => {
  it('keeps every value of a repeated key, in order, and empty assignments', () => {
    const sections = parseUnit(
      [
        '# comment',
        '[Unit]',
        'Description=API',
        '',
        '[Service]',
        'User=johanna',
        'InaccessiblePaths=-/run/docker.sock',
        'InaccessiblePaths=-/run/containerd',
        'CapabilityBoundingSet=',
        '; another comment',
        'ExecStart=/usr/bin/node \\',
        '  dist/main.js',
      ].join('\n'),
    );
    expect(sections).toEqual({
      Unit: { Description: ['API'] },
      Service: {
        User: ['johanna'],
        InaccessiblePaths: ['-/run/docker.sock', '-/run/containerd'],
        CapabilityBoundingSet: [''],
        ExecStart: ['/usr/bin/node dist/main.js'],
      },
    });
  });

  it('wraps a unit under the key the checks select on', () => {
    expect(unitAsJson('a.service', '[Service]\nUser=root\n')).toEqual({
      exocortexUnit: { name: 'a.service', sections: { Service: { User: ['root'] } } },
    });
  });
});
