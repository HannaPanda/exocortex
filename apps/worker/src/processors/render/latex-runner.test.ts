import { describe, expect, it } from 'vitest';

import { buildInputArchive, buildSandboxRequest, type LatexRunRequest } from './latex-runner';

const request: LatexRunRequest = {
  image: 'render:test',
  socketPath: '/nowhere.sock',
  markdown: '![P](assets/a1.png "exocortex:33:1")',
  metadataYaml: 'title: "T"\n',
  template: null,
  assets: [{ name: 'a1.png', bytes: Buffer.from('png') }],
  tableOfContents: false,
  timeoutMs: 1_000,
  maxArtifactBytes: 1_000,
};

describe('the build that is sent to the container', () => {
  it('carries the image filter Pandoc is told to run (issue #416)', () => {
    const archive = buildInputArchive(request).toString('latin1');
    expect(archive).toContain('images.lua');
    expect(archive).toContain('function Image(image)');
    expect(buildSandboxRequest(request)).toMatchObject({
      script: expect.stringContaining('--lua-filter=images.lua') as string,
    });
  });
});
