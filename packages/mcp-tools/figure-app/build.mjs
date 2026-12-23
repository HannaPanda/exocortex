#!/usr/bin/env node
/**
 * Bundles the figure view into the one HTML document an MCP host is handed
 * (`ui://exocortex/figure`, ADR-154), as `dist/figure-app.html`.
 *
 * Everything is inline, because a host allows such a document no address to
 * load from.
 */
import { writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The contracts are built as CommonJS, out of which a bundler can leave nothing,
 * so the view takes their sources. They are one barrel of schemas, each a call
 * esbuild cannot prove harmless. They are: nothing in there does anything on
 * import, so what the figure does not use may go.
 */
const contracts = resolve(here, '../../contracts/src/index.ts');
const onlyUsedContracts = {
  name: 'only-used-contracts',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /.*/ }, async (args) => {
      if (args.pluginData === 'resolved') return undefined;
      if (args.path === '@exocortex/contracts') return { path: contracts, sideEffects: false };
      const { path, namespace, errors } = await pluginBuild.resolve(args.path, {
        importer: args.importer,
        kind: args.kind,
        resolveDir: args.resolveDir,
        pluginData: 'resolved',
      });
      if (errors.length > 0 || !/packages\/contracts\/src\//.test(path)) return undefined;
      return { path, namespace, sideEffects: false };
    });
  },
};

/** zod brings its error messages in fifty languages; nobody reads one here. */
const oneZodLanguage = {
  name: 'one-zod-language',
  setup(pluginBuild) {
    pluginBuild.onLoad({ filter: /zod\/v4\/locales\/index\.js$/ }, () => ({
      contents: "export { default as en } from './en.js';",
      loader: 'js',
    }));
  },
};

const bundled = await build({
  entryPoints: [resolve(here, 'view.ts')],
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  legalComments: 'none',
  write: false,
  plugins: [oneZodLanguage, onlyUsedContracts],
});
const script = bundled.outputFiles[0].text;
// The script stands inside a <script> element, which the first closing tag ends.
if (/<\/script|<!--/i.test(script)) throw new Error('The bundle would end its own script element');
const css = await build({
  entryPoints: [resolve(here, 'view.css')],
  minify: true,
  target: ['chrome123', 'safari17.5', 'firefox120'],
  write: false,
});

const html = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>eXocortex</title>
<style>${css.outputFiles[0].text.trim()}</style>
</head>
<body>
<main></main>
<script type="module">${script.trim()}</script>
</body>
</html>
`;
await writeFile(resolve(here, '../dist/figure-app.html'), html);
process.stdout.write(`figure-app.html: ${String(Math.round(html.length / 1024))} KB\n`);
